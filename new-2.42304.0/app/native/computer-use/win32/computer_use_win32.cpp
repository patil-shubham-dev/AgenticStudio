// Win32 computer-use driver for the clone (Electron-hosted Node-API addon).
//
// The addon answers one export, call(method, paramsJson), with {ok, result} or {ok:false, error:{code,message,details?}}.
// It is the Windows counterpart of the macOS computer_use.node: GDI/PrintWindow capture, SendInput pointer and keyboard
// delivery, and Microsoft UI Automation for the accessibility tree and element-targeted actions.
//
// Fail-closed rules enforced here, not only in the JS service:
//   * A captured window belongs to the process that owns it. The executable -> bundle id map (identity_generated.h,
//     generated from win32/identity.json) is the only truth; a requested bundle id that does not match the window's
//     process is refused as foreign_pid. Nothing the renderer says can attribute a window to another app.
//   * Element indexes refer to one summary (summaryId) of one window. An action re-walks the tree and finds the element
//     by its UI Automation runtime id, so a re-render cannot silently retarget the index; a missing runtime id is
//     listed_element_gone, and a role other than the expected/recorded one is role_mismatch.
//   * A password control (CurrentIsPassword), a secure desktop, or a locked input desktop refuses actions
//     (secure_input_active / screen_locked). UIA value text of a password control is never read into a result.
//   * Raw input refuses when the target point is owned by another top-level window
//     (anotherWindowIsOnTopAtThePressPoint), when the target process cannot be opened (elevated_target), or when the
//     window moved since the caller aimed at it.
//   * Every UIA pattern is probed before it is used; an element without Invoke/Value/Scroll/Toggle/SelectionItem answers
//     unsupported with a reason code from reason-policy.cjs instead of guessing.
//
// Element frames are physical screen pixels (the thread DPI context is set per call), and window bounds are too.
#define WIN32_LEAN_AND_MEAN
#define WINVER 0x0A00
#define _WIN32_WINNT 0x0A00
#include <windows.h>
#include <UIAutomation.h>
#include <oleauto.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>
#include <algorithm>
#include <cmath>
#include <map>
#include <string>
#include <vector>
#include "../Sources/ComputerUseNAPI/node_api_min.h"
#include "identity_generated.h"

static const CLSID kCuiAutomation = {0xff48dba4, 0x60ef, 0x4201, {0xaa, 0x87, 0x54, 0x10, 0x3e, 0xef, 0x59, 0x4e}};

// ───────────────────────────────────────────── JSON ─────────────────────────────────────────────
namespace json {
struct Value {
  enum Type { NUL, BOOL, NUMBER, STRING, ARRAY, OBJECT } type = NUL;
  bool b = false;
  double n = 0;
  std::string s;
  std::vector<Value> items;
  std::map<std::string, Value> fields;

  bool has(const char* key) const { return type == OBJECT && fields.find(key) != fields.end(); }
  const Value* find(const char* key) const {
    if (type != OBJECT) return nullptr;
    auto it = fields.find(key);
    return it == fields.end() ? nullptr : &it->second;
  }
  std::string str(const char* key, const std::string& fallback = "") const {
    const Value* v = find(key);
    return v && v->type == STRING ? v->s : fallback;
  }
  double num(const char* key, double fallback = 0) const {
    const Value* v = find(key);
    return v && v->type == NUMBER ? v->n : fallback;
  }
  bool boolean(const char* key, bool fallback = false) const {
    const Value* v = find(key);
    return v && v->type == BOOL ? v->b : fallback;
  }
};

struct Parser {
  const char* p;
  const char* end;
  int depth = 0;

  void skip() { while (p < end && (*p == ' ' || *p == '\t' || *p == '\n' || *p == '\r')) ++p; }
  bool literal(const char* text) {
    size_t n = strlen(text);
    if (size_t(end - p) < n || strncmp(p, text, n) != 0) return false;
    p += n;
    return true;
  }
  static void utf8(std::string& out, unsigned cp) {
    if (cp <= 0x7f) out.push_back(char(cp));
    else if (cp <= 0x7ff) { out.push_back(char(0xc0 | (cp >> 6))); out.push_back(char(0x80 | (cp & 0x3f))); }
    else if (cp <= 0xffff) { out.push_back(char(0xe0 | (cp >> 12))); out.push_back(char(0x80 | ((cp >> 6) & 0x3f))); out.push_back(char(0x80 | (cp & 0x3f))); }
    else { out.push_back(char(0xf0 | (cp >> 18))); out.push_back(char(0x80 | ((cp >> 12) & 0x3f))); out.push_back(char(0x80 | ((cp >> 6) & 0x3f))); out.push_back(char(0x80 | (cp & 0x3f))); }
  }
  bool hex4(unsigned* out) {
    if (end - p < 4) return false;
    unsigned value = 0;
    for (int i = 0; i < 4; ++i) {
      char c = *p++;
      value <<= 4;
      if (c >= '0' && c <= '9') value |= unsigned(c - '0');
      else if (c >= 'a' && c <= 'f') value |= unsigned(c - 'a' + 10);
      else if (c >= 'A' && c <= 'F') value |= unsigned(c - 'A' + 10);
      else return false;
    }
    *out = value;
    return true;
  }
  bool string(std::string& out) {
    if (p >= end || *p != '"') return false;
    ++p;
    out.clear();
    while (p < end) {
      char c = *p++;
      if (c == '"') return true;
      if (c != '\\') { out.push_back(c); continue; }
      if (p >= end) return false;
      char esc = *p++;
      switch (esc) {
        case '"': out.push_back('"'); break;
        case '\\': out.push_back('\\'); break;
        case '/': out.push_back('/'); break;
        case 'b': out.push_back('\b'); break;
        case 'f': out.push_back('\f'); break;
        case 'n': out.push_back('\n'); break;
        case 'r': out.push_back('\r'); break;
        case 't': out.push_back('\t'); break;
        case 'u': {
          unsigned cp = 0;
          if (!hex4(&cp)) return false;
          if (cp >= 0xd800 && cp <= 0xdbff && end - p >= 6 && p[0] == '\\' && p[1] == 'u') {
            p += 2;
            unsigned low = 0;
            if (!hex4(&low)) return false;
            cp = 0x10000 + ((cp - 0xd800) << 10) + (low - 0xdc00);
          }
          utf8(out, cp);
          break;
        }
        default: return false;
      }
    }
    return false;
  }
  bool value(Value& out) {
    if (++depth > 32) return false;
    skip();
    if (p >= end) return false;
    bool ok = false;
    if (*p == '{') {
      ++p;
      out.type = Value::OBJECT;
      skip();
      if (p < end && *p == '}') { ++p; ok = true; }
      else {
        for (;;) {
          skip();
          std::string key;
          if (!string(key)) break;
          skip();
          if (p >= end || *p != ':') break;
          ++p;
          Value member;
          if (!value(member)) break;
          out.fields[key] = std::move(member);
          skip();
          if (p < end && *p == ',') { ++p; continue; }
          if (p < end && *p == '}') { ++p; ok = true; }
          break;
        }
      }
    } else if (*p == '[') {
      ++p;
      out.type = Value::ARRAY;
      skip();
      if (p < end && *p == ']') { ++p; ok = true; }
      else {
        for (;;) {
          Value member;
          if (!value(member)) break;
          out.items.push_back(std::move(member));
          skip();
          if (p < end && *p == ',') { ++p; continue; }
          if (p < end && *p == ']') { ++p; ok = true; }
          break;
        }
      }
    } else if (*p == '"') {
      out.type = Value::STRING;
      ok = string(out.s);
    } else if (literal("true")) {
      out.type = Value::BOOL; out.b = true; ok = true;
    } else if (literal("false")) {
      out.type = Value::BOOL; out.b = false; ok = true;
    } else if (literal("null")) {
      out.type = Value::NUL; ok = true;
    } else {
      const char* start = p;
      if (p < end && (*p == '-' || *p == '+')) ++p;
      bool digits = false;
      while (p < end && ((*p >= '0' && *p <= '9') || *p == '.' || *p == 'e' || *p == 'E' || *p == '-' || *p == '+')) { digits = digits || (*p >= '0' && *p <= '9'); ++p; }
      if (digits && p > start) { out.type = Value::NUMBER; out.n = strtod(start, nullptr); ok = true; }
    }
    --depth;
    return ok;
  }
  bool operator()(const char* text, size_t length, Value& out) {
    p = text; end = text + length;
    if (!value(out)) return false;
    skip();
    return p == end;
  }
};

inline bool parse(const char* text, Value& out) {
  if (!text) return false;
  Parser parser;
  return parser(text, strlen(text), out);
}

/** A JSON string literal; raw UTF-8 passes through, control characters are escaped. */
inline std::string quote(const std::string& value) {
  std::string out = "\"";
  for (unsigned char c : value) {
    switch (c) {
      case '"': out += "\\\""; break;
      case '\\': out += "\\\\"; break;
      case '\n': out += "\\n"; break;
      case '\r': out += "\\r"; break;
      case '\t': out += "\\t"; break;
      default:
        if (c < 0x20) { char buf[8]; snprintf(buf, sizeof buf, "\\u%04x", c); out += buf; }
        else out.push_back(char(c));
    }
  }
  out.push_back('"');
  return out;
}

inline std::string number(long long value) { return std::to_string(value); }
inline std::string number(double value) {
  char buffer[64];
  if (std::fabs(value - std::round(value)) < 1e-9) snprintf(buffer, sizeof buffer, "%.0f", value);
  else snprintf(buffer, sizeof buffer, "%.4f", value);
  return buffer;
}
}  // namespace json

// ─────────────────────────────────────── strings and COM ───────────────────────────────────────
static std::string toUtf8(const std::wstring& value) {
  if (value.empty()) return {};
  int size = WideCharToMultiByte(CP_UTF8, 0, value.data(), int(value.size()), nullptr, 0, nullptr, nullptr);
  if (size <= 0) return {};
  std::string out(size_t(size), '\0');
  WideCharToMultiByte(CP_UTF8, 0, value.data(), int(value.size()), out.data(), size, nullptr, nullptr);
  return out;
}

static std::wstring toWide(const std::string& value) {
  if (value.empty()) return {};
  int size = MultiByteToWideChar(CP_UTF8, 0, value.data(), int(value.size()), nullptr, 0);
  if (size <= 0) return {};
  std::wstring out(size_t(size), L'\0');
  MultiByteToWideChar(CP_UTF8, 0, value.data(), int(value.size()), out.data(), size);
  return out;
}

template <typename T>
struct ComPtr {
  T* p = nullptr;
  ComPtr() = default;
  ComPtr(const ComPtr&) = delete;
  ComPtr& operator=(const ComPtr&) = delete;
  ComPtr(ComPtr&& other) noexcept : p(other.p) { other.p = nullptr; }
  ComPtr& operator=(ComPtr&& other) noexcept {
    if (this != &other) { reset(); p = other.p; other.p = nullptr; }
    return *this;
  }
  ~ComPtr() { if (p) p->Release(); }
  T** addr() { return &p; }
  T* operator->() const { return p; }
  explicit operator bool() const { return p != nullptr; }
  T* detach() { T* value = p; p = nullptr; return value; }
  void reset() { if (p) { p->Release(); p = nullptr; } }
};

// One apartment per calling thread, kept for the life of the addon: cached summaries are index/role/runtime-id
// records, never COM pointers, so no interface outlives its call. CoUninitialize is deliberately not called.
static thread_local bool g_comReady = false;
static bool ensureCom() {
  if (g_comReady) return true;
  HRESULT hr = CoInitializeEx(nullptr, COINIT_APARTMENTTHREADED);
  if (SUCCEEDED(hr)) g_comReady = true;
  return g_comReady;
}

/** Physical pixels per the thread's DPI context, so element frames and caller points agree. */
struct DpiScope {
  DPI_AWARENESS_CONTEXT previous = nullptr;
  DpiScope() { previous = SetThreadDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2); }
  ~DpiScope() { if (previous) SetThreadDpiAwarenessContext(previous); }
};

// ─────────────────────────────────────── identity policy ───────────────────────────────────────
static std::string lowerBaseName(const std::wstring& path) {
  std::wstring name = path;
  size_t slash = name.find_last_of(L"\\/");
  if (slash != std::wstring::npos) name = name.substr(slash + 1);
  std::string utf8 = toUtf8(name);
  for (char& c : utf8) if (c >= 'A' && c <= 'Z') c = char(c - 'A' + 'a');
  return utf8;
}

static bool processImageName(DWORD pid, std::wstring& out) {
  HANDLE process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, pid);
  if (!process) return false;
  wchar_t buffer[1024];
  DWORD size = (DWORD)(sizeof(buffer) / sizeof(buffer[0]));
  bool ok = QueryFullProcessImageNameW(process, 0, buffer, &size) != FALSE;
  CloseHandle(process);
  if (!ok) return false;
  out.assign(buffer, size);
  return true;
}

/** The granted-app id of a process, from its own executable image. Never from a caller-supplied name. */
static std::string bundleIdForPid(DWORD pid, std::string* executable = nullptr) {
  std::wstring image;
  std::string base;
  if (!processImageName(pid, image)) {
    if (executable) *executable = "";
    return {};
  }
  base = lowerBaseName(image);
  if (executable) *executable = base;
  for (unsigned i = 0; i < kCuIdentityCount; ++i) {
    if (base == kCuIdentities[i].exe) return kCuIdentities[i].bundle;
  }
  std::string derived = kCuUnknownBundlePrefix;
  if (base.size() > 4 && base.compare(base.size() - 4, 4, ".exe") == 0) base.resize(base.size() - 4);
  bool lastWasDash = true;
  for (char c : base) {
    bool ok = (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c == '.' || c == '-';
    if (ok) { derived.push_back(c); lastWasDash = c == '.' || c == '-'; }
    else if (!lastWasDash) { derived.push_back('-'); lastWasDash = true; }
  }
  while (!derived.empty() && (derived.back() == '-' || derived.back() == '.')) derived.pop_back();
  return derived.size() > strlen(kCuUnknownBundlePrefix) ? derived : std::string();
}

static bool targetProcessQueryable(DWORD pid) {
  HANDLE process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, pid);
  if (!process) return false;
  CloseHandle(process);
  return true;
}

static bool secureDesktopActive() {
  HDESK desktop = OpenInputDesktop(0, FALSE, DESKTOP_READOBJECTS | DESKTOP_SWITCHDESKTOP);
  if (!desktop) return true;  // a locked session denies the input desktop
  wchar_t name[256] = {0};
  DWORD needed = 0;
  bool secure = false;
  if (GetUserObjectInformationW(desktop, UOI_NAME, name, sizeof(name) - sizeof(wchar_t), &needed)) {
    secure = _wcsicmp(name, L"Default") != 0;
  }
  CloseDesktop(desktop);
  return secure;
}

static std::string error(const char* code, const std::string& message);
static std::string result(const std::string& payload);
static std::string unsupported(const char* reason, const std::string& extra = "") {
  return result(std::string("{\"outcome\":\"unsupported\",\"reasonCode\":") + json::quote(reason) +
                ",\"path\":\"unavailable\",\"blocked\":true" + extra + "}");
}

// ─────────────────────────────────────────── UIA roles ───────────────────────────────────────────
static const char* controlRole(CONTROLTYPEID type, bool password) {
  if (password) return "AXSecureTextField";
  switch (type) {
    case UIA_ButtonControlTypeId: return "AXButton";
    case UIA_SplitButtonControlTypeId: return "AXButton";
    case UIA_EditControlTypeId: return "AXTextField";
    case UIA_DocumentControlTypeId: return "AXTextArea";
    case UIA_TextControlTypeId: return "AXStaticText";
    case UIA_CheckBoxControlTypeId: return "AXCheckBox";
    case UIA_RadioButtonControlTypeId: return "AXRadioButton";
    case UIA_ComboBoxControlTypeId: return "AXComboBox";
    case UIA_ListControlTypeId: return "AXList";
    case UIA_ListItemControlTypeId: return "AXListItem";
    case UIA_MenuItemControlTypeId: return "AXMenuItem";
    case UIA_MenuControlTypeId: return "AXMenu";
    case UIA_MenuBarControlTypeId: return "AXMenuBar";
    case UIA_TabControlTypeId: return "AXTabGroup";
    case UIA_TabItemControlTypeId: return "AXRadioButton";
    case UIA_HyperlinkControlTypeId: return "AXLink";
    case UIA_TreeControlTypeId: return "AXOutline";
    case UIA_TreeItemControlTypeId: return "AXRow";
    case UIA_DataItemControlTypeId: return "AXRow";
    case UIA_DataGridControlTypeId: return "AXTable";
    case UIA_TableControlTypeId: return "AXTable";
    case UIA_HeaderControlTypeId: return "AXHeading";
    case UIA_HeaderItemControlTypeId: return "AXHeading";
    case UIA_ScrollBarControlTypeId: return "AXScrollBar";
    case UIA_SliderControlTypeId: return "AXSlider";
    case UIA_ProgressBarControlTypeId: return "AXProgressIndicator";
    case UIA_ToolBarControlTypeId: return "AXToolbar";
    case UIA_StatusBarControlTypeId: return "AXStatusBar";
    case UIA_TitleBarControlTypeId: return "AXTitleBar";
    case UIA_SeparatorControlTypeId: return "AXSeparator";
    case UIA_WindowControlTypeId: return "AXWindow";
    case UIA_PaneControlTypeId: return "AXGroup";
    case UIA_GroupControlTypeId: return "AXGroup";
    case UIA_CustomControlTypeId: return "AXGroup";
    case UIA_ThumbControlTypeId: return "AXValueIndicator";
    default: return "AXGroup";
  }
}

static bool actionableRole(const std::string& role) {
  static const char* kActionable[] = {"AXButton", "AXTextField", "AXTextArea", "AXCheckBox", "AXRadioButton", "AXComboBox",
    "AXList", "AXListItem", "AXMenuItem", "AXMenu", "AXMenuBar", "AXTabGroup", "AXLink", "AXOutline", "AXRow", "AXTable",
    "AXScrollBar", "AXSlider", "AXSecureTextField", "AXWindow", "AXHeading"};
  for (const char* candidate : kActionable) if (role == candidate) return true;
  return false;
}

static std::string normalizedRole(const std::string& role) {
  std::string out;
  size_t start = (role.size() >= 2 && (role[0] == 'A' || role[0] == 'a') && (role[1] == 'X' || role[1] == 'x')) ? 2 : 0;
  for (size_t i = start; i < role.size(); ++i) {
    char c = role[i];
    if (c >= 'A' && c <= 'Z') c = char(c - 'A' + 'a');
    out.push_back(c);
  }
  return out;
}

// ───────────────────────────────────── element traversal ─────────────────────────────────────
struct LiveElement {
  ComPtr<IUIAutomationElement> element;
  std::vector<int> runtimeId;
  std::string role;
  std::wstring name;
  RECT frame{};
  bool secure = false;
  bool enabled = true;
  bool focused = false;
  bool offscreen = false;
  int pid = 0;
};

static std::vector<int> runtimeIdOf(IUIAutomationElement* element) {
  std::vector<int> out;
  SAFEARRAY* array = nullptr;
  if (FAILED(element->GetRuntimeId(&array)) || !array) return out;
  LONG lower = 0, upper = -1;
  if (SUCCEEDED(SafeArrayGetLBound(array, 1, &lower)) && SUCCEEDED(SafeArrayGetUBound(array, 1, &upper))) {
    for (LONG i = lower; i <= upper && out.size() < 32; ++i) {
      LONG value = 0;
      if (SUCCEEDED(SafeArrayGetElement(array, &i, &value))) out.push_back(int(value));
    }
  }
  SafeArrayDestroy(array);
  return out;
}

static std::string describeElementJson(const LiveElement& element, int index) {
  std::string out = "{\"index\":" + std::to_string(index) + ",\"role\":" + json::quote(element.role);
  // A password control's name is not reported either: the summary says a secure field exists, never what it holds.
  if (!element.name.empty() && !element.secure) out += ",\"title\":" + json::quote(toUtf8(element.name));
  out += ",\"enabled\":";
  out += element.enabled ? "true" : "false";
  out += ",\"secure\":";
  out += element.secure ? "true" : "false";
  if (element.focused) out += ",\"focused\":true";
  out += ",\"frame\":{\"x\":" + std::to_string(element.frame.left) + ",\"y\":" + std::to_string(element.frame.top) +
         ",\"width\":" + std::to_string(element.frame.right - element.frame.left) +
         ",\"height\":" + std::to_string(element.frame.bottom - element.frame.top) + "}}";
  return out;
}

static void visitElement(IUIAutomationElement* element, LiveElement& live) {
  live.element.p = element;
  element->AddRef();
  live.runtimeId = runtimeIdOf(element);
  CONTROLTYPEID type = UIA_GroupControlTypeId;
  element->get_CurrentControlType(&type);
  BOOL password = FALSE, enabled = TRUE, focused = FALSE, offscreen = FALSE;
  element->get_CurrentIsPassword(&password);
  element->get_CurrentIsEnabled(&enabled);
  element->get_CurrentHasKeyboardFocus(&focused);
  element->get_CurrentIsOffscreen(&offscreen);
  live.secure = password != FALSE;
  live.enabled = enabled != FALSE;
  live.focused = focused != FALSE;
  live.offscreen = offscreen != FALSE;
  live.role = controlRole(type, live.secure);
  element->get_CurrentProcessId(&live.pid);
  RECT rect{};
  element->get_CurrentBoundingRectangle(&rect);
  live.frame = rect;
  BSTR name = nullptr;
  if (SUCCEEDED(element->get_CurrentName(&name)) && name) {
    live.name.assign(name, SysStringLen(name));
    SysFreeString(name);
  }
}

// Depth-first pre-order, capped: the same order on every walk, so a summary's [N] always names the same element of
// that walk. A snapshot keeps only runtime ids and metadata; the COM interfaces live for one call.
static void walkChildren(IUIAutomationTreeWalker* walker, IUIAutomationElement* parent, int depth,
                         std::vector<LiveElement>& out) {
  if (!walker || depth >= int(kCuMaxDepth) || out.size() >= kCuMaxElements) return;
  ComPtr<IUIAutomationElement> child;
  if (FAILED(walker->GetFirstChildElement(parent, child.addr())) || !child) return;
  ComPtr<IUIAutomationElement> current;
  current.p = child.detach();
  while (current && out.size() < kCuMaxElements) {
    LiveElement live;
    visitElement(current.p, live);
    const bool include = !live.name.empty() || actionableRole(live.role);
    if (include) out.push_back(std::move(live));
    // Children are visited even when the parent was filtered out (a named child below an unnamed pane is reachable).
    walkChildren(walker, current.p, depth + 1, out);
    ComPtr<IUIAutomationElement> next;
    if (FAILED(walker->GetNextSiblingElement(current.p, next.addr())) || !next) break;
    current.p = next.detach();
  }
}

static bool walkWindow(IUIAutomation* automation, HWND hwnd, std::vector<LiveElement>& out) {
  out.clear();
  ComPtr<IUIAutomationElement> root;
  if (FAILED(automation->ElementFromHandle(hwnd, root.addr())) || !root) return false;
  ComPtr<IUIAutomationTreeWalker> tree;
  if (FAILED(automation->get_ControlViewWalker(tree.addr())) || !tree) return false;
  LiveElement rootLive;
  visitElement(root.p, rootLive);
  out.push_back(std::move(rootLive));
  walkChildren(tree.p, root.p, 0, out);
  return true;
}

// ─────────────────────────────────── element summaries (indexes) ───────────────────────────────────
struct SummaryElement {
  std::vector<int> runtimeId;
  std::string role;
  std::wstring name;
  RECT frame{};
  bool secure = false;
  DWORD pid = 0;
};

struct WindowSummary {
  HWND hwnd = nullptr;
  unsigned long long summaryId = 0;
  DWORD thread = 0;
  std::vector<SummaryElement> elements;
};

static std::map<HWND, WindowSummary> g_summaries;
static unsigned long long g_nextSummaryId = 1;

static void rememberSummary(HWND hwnd, const std::vector<LiveElement>& live) {
  WindowSummary summary;
  summary.hwnd = hwnd;
  summary.summaryId = g_nextSummaryId++;
  summary.thread = GetCurrentThreadId();
  for (const LiveElement& element : live) {
    SummaryElement record;
    record.runtimeId = element.runtimeId;
    record.role = element.role;
    record.name = element.name;
    record.frame = element.frame;
    record.secure = element.secure;
    record.pid = element.pid;
    summary.elements.push_back(std::move(record));
  }
  g_summaries[hwnd] = std::move(summary);
  // Keep the last eight windows only; a summary is a short-lived index, not a window registry.
  while (g_summaries.size() > 8) {
    auto oldest = g_summaries.begin();
    for (auto it = g_summaries.begin(); it != g_summaries.end(); ++it) if (it->second.summaryId < oldest->second.summaryId) oldest = it;
    g_summaries.erase(oldest);
  }
}

static const WindowSummary* findSummary(HWND hwnd) {
  auto it = g_summaries.find(hwnd);
  if (it == g_summaries.end()) return nullptr;
  if (it->second.thread != GetCurrentThreadId()) return nullptr;  // COM metadata is per apartment; re-capture.
  return &it->second;
}

// ───────────────────────────────────────── window helpers ─────────────────────────────────────────
struct WindowInfo {
  HWND hwnd = nullptr;
  DWORD pid = 0;
  std::string bundleId;
  std::string executable;
  std::wstring title;
  RECT bounds{};
  bool minimized = false;
  bool auxiliary = false;
  bool elevated = false;
  bool queryable = true;
};

static bool describeWindow(HWND hwnd, WindowInfo& info) {
  if (!hwnd || !IsWindow(hwnd)) return false;
  info.hwnd = hwnd;
  wchar_t title[512] = {0};
  int length = GetWindowTextW(hwnd, title, int(sizeof(title) / sizeof(title[0])) - 1);
  info.title.assign(title, size_t(length > 0 ? length : 0));
  GetWindowThreadProcessId(hwnd, &info.pid);
  info.bundleId = bundleIdForPid(info.pid, &info.executable);
  info.queryable = targetProcessQueryable(info.pid);
  info.elevated = !info.queryable;
  info.minimized = IsIconic(hwnd) != FALSE;
  info.auxiliary = (GetWindowLongPtrW(hwnd, GWL_EXSTYLE) & WS_EX_TOOLWINDOW) != 0;
  RECT rect{};
  if (GetWindowRect(hwnd, &rect)) info.bounds = rect;
  return true;
}

struct EnumContext {
  std::string filter;
  std::vector<WindowInfo> windows;
};

static BOOL CALLBACK enumWindowProc(HWND hwnd, LPARAM param) {
  EnumContext* context = reinterpret_cast<EnumContext*>(param);
  if (context->windows.size() >= kCuMaxWindows) return FALSE;
  if (!IsWindowVisible(hwnd)) return TRUE;
  if (GetAncestor(hwnd, GA_ROOT) != hwnd) return TRUE;
  WindowInfo info;
  if (!describeWindow(hwnd, info)) return TRUE;
  if (info.title.empty() && info.auxiliary) return TRUE;
  if (info.title.empty()) return TRUE;
  if (!context->filter.empty() && info.bundleId != context->filter) return TRUE;
  if (info.bundleId.empty()) return TRUE;
  context->windows.push_back(std::move(info));
  return TRUE;
}

static std::string windowsJson(const std::vector<WindowInfo>& windows) {
  std::string out = "{\"windows\":[";
  bool first = true;
  for (const WindowInfo& window : windows) {
    if (!first) out += ",";
    first = false;
    out += "{\"window_id\":" + json::number((long long)(uintptr_t)window.hwnd);
    out += ",\"title\":" + json::quote(toUtf8(window.title));
    out += ",\"bundle_id\":" + json::quote(window.bundleId);
    out += ",\"process_id\":" + json::number((long long)window.pid);
    out += ",\"executable\":" + json::quote(window.executable);
    out += ",\"is_auxiliary\":";
    out += window.auxiliary ? "true" : "false";
    out += ",\"minimized\":";
    out += window.minimized ? "true" : "false";
    out += ",\"elevated\":";
    out += window.elevated ? "true" : "false";
    out += ",\"bounds\":{\"x\":" + std::to_string(window.bounds.left) + ",\"y\":" + std::to_string(window.bounds.top) +
           ",\"width\":" + std::to_string(window.bounds.right - window.bounds.left) +
           ",\"height\":" + std::to_string(window.bounds.bottom - window.bounds.top) + "}}";
  }
  out += "]}";
  return out;
}

static HWND topLevelAt(POINT point) {
  HWND hwnd = WindowFromPoint(point);
  if (!hwnd) return nullptr;
  return GetAncestor(hwnd, GA_ROOT);
}

// ──────────────────────────────────── target resolution ────────────────────────────────────
struct TargetResolution {
  std::string errorCode;      // non-empty: refusal code
  std::string errorMessage;
  HWND hwnd = nullptr;
  WindowInfo window;
  LiveElement element;        // valid when needElement
  bool hasElement = false;
  std::string extra;          // extra JSON fields for the refusal
};

static bool windowFromParams(const json::Value& params, HWND* out, std::string& code, std::string& message) {
  double raw = params.num("windowId", 0);
  if (params.has("windowId")) {
    if (raw <= 0) { code = "bad_args"; message = "windowId must be a positive number."; return false; }
    HWND hwnd = (HWND)(uintptr_t)(unsigned long long)raw;
    if (!IsWindow(hwnd)) { code = "window_not_in_app"; message = "The window no longer exists."; return false; }
    *out = hwnd;
    return true;
  }
  HWND foreground = GetForegroundWindow();
  if (!foreground) { code = "window_not_found"; message = "There is no foreground window."; return false; }
  *out = foreground;
  return true;
}

/** Verifies a requested bundle id against the window's own process image; empty requested ids are mapped, never trusted. */
static bool checkOwnership(const WindowInfo& window, const std::string& requested, std::string& code, std::string& message) {
  if (window.bundleId.empty()) { code = "unattributed_window"; message = "The window's process could not be attributed to an app."; return false; }
  if (!requested.empty() && window.bundleId != requested) {
    code = "foreign_pid";
    message = "The window belongs to " + window.bundleId + ", not " + requested + ".";
    return false;
  }
  if (window.elevated) { code = "elevated_target"; message = "The target process is elevated or owned by another user, so its controls cannot be inspected safely."; return false; }
  return true;
}

static bool resolveTarget(IUIAutomation* automation, const json::Value& params, bool needElement, TargetResolution& out) {
  HWND hwnd = nullptr;
  if (!windowFromParams(params, &hwnd, out.errorCode, out.errorMessage)) return false;
  out.hwnd = hwnd;
  if (!describeWindow(hwnd, out.window)) { out.errorCode = "window_not_in_app"; out.errorMessage = "The window no longer exists."; return false; }
  if (!checkOwnership(out.window, params.str("bundleId"), out.errorCode, out.errorMessage)) {
    if (out.errorCode == "elevated_target") out.extra = ",\"bundleId\":" + json::quote(out.window.bundleId);
    return false;
  }
  if (secureDesktopActive()) { out.errorCode = "screen_locked"; out.errorMessage = "The Windows secure desktop is active."; return false; }
  if (!needElement) return true;

  const double indexValue = params.num("elementIndex", -1);
  const bool byIndex = params.has("elementIndex");
  const bool byPoint = params.has("winLocalPt") || (params.has("x") && params.has("y"));
  const bool focused = params.boolean("focused", false);

  if (focused) {
    ComPtr<IUIAutomationElement> element;
    if (FAILED(automation->GetFocusedElement(element.addr())) || !element) {
      out.errorCode = "no_focused_element"; out.errorMessage = "The window's app reports no focused element."; return false;
    }
    visitElement(element.p, out.element);
    if (DWORD(out.element.pid) != out.window.pid) {
      out.errorCode = "focus_in_sibling_window"; out.errorMessage = "The keyboard focus is not in this window."; return false;
    }
    out.hasElement = true;
    return true;
  }

  if (byIndex) {
    if (!(indexValue >= 0) || indexValue != std::floor(indexValue)) {
      out.errorCode = "bad_args"; out.errorMessage = "elementIndex must be a non-negative integer."; return false;
    }
    const WindowSummary* summary = findSummary(hwnd);
    if (!summary) { out.errorCode = "listed_element_gone"; out.errorMessage = "No element summary is held for this window; take a screenshot first."; return false; }
    if (params.has("summaryId") && (unsigned long long)params.num("summaryId", -1) != summary->summaryId) {
      out.errorCode = "listed_element_gone"; out.errorMessage = "The element summary this index came from has been replaced; take a new screenshot."; return false;
    }
    size_t index = size_t(indexValue);
    if (index >= summary->elements.size()) { out.errorCode = "listed_element_gone"; out.errorMessage = "elementIndex names nothing in the last summary."; return false; }
    const SummaryElement& recorded = summary->elements[index];
    const std::string expected = params.str("expectRole");
    if (!expected.empty() && normalizedRole(expected) != normalizedRole(recorded.role)) {
      out.errorCode = "role_mismatch"; out.errorMessage = "The element at this index is not the role the summary recorded."; return false;
    }
    if (recorded.secure) { out.errorCode = "secure_input_active"; out.errorMessage = "The element is a password field; its contents are never read or written."; return false; }
    // Re-walk and find the same element by runtime id: a re-render cannot move this index to another control.
    std::vector<LiveElement> live;
    if (!walkWindow(automation, hwnd, live)) { out.errorCode = "ax_error"; out.errorMessage = "The UI Automation tree could not be walked."; return false; }
    int match = -1;
    if (!recorded.runtimeId.empty()) {
      for (size_t i = 0; i < live.size(); ++i) if (live[i].runtimeId == recorded.runtimeId) { match = int(i); break; }
    } else if (index < live.size() && normalizedRole(live[index].role) == normalizedRole(recorded.role) &&
               EqualRect(&live[index].frame, &recorded.frame)) {
      match = int(index);
    }
    if (match < 0) { out.errorCode = "listed_element_gone"; out.errorMessage = "The element is no longer in the window (it re-rendered or closed); take a new screenshot."; return false; }
    if (normalizedRole(live[size_t(match)].role) != normalizedRole(recorded.role)) {
      out.errorCode = "role_mismatch"; out.errorMessage = "The element changed role since the summary."; return false;
    }
    if (!live[size_t(match)].element) { out.errorCode = "listed_element_gone"; out.errorMessage = "The element went away during the walk."; return false; }
    // The moved LiveElement keeps the walk's reference; the vector's slot is left empty and releases nothing twice.
    out.element = std::move(live[size_t(match)]);
    out.hasElement = true;
    return true;
  }

  if (byPoint) {
    double localX = params.num("winLocalPt", params.num("x", 0));
    double localY = params.num("winLocalPt", 0);
    if (params.has("winLocalPt")) {
      const json::Value* point = params.find("winLocalPt");
      if (!point || point->type != json::Value::ARRAY || point->items.size() != 2 ||
          point->items[0].type != json::Value::NUMBER || point->items[1].type != json::Value::NUMBER) {
        out.errorCode = "bad_args"; out.errorMessage = "winLocalPt must be [x, y]."; return false;
      }
      localX = point->items[0].n;
      localY = point->items[1].n;
    }
    POINT screen{out.window.bounds.left + LONG(std::lround(localX)), out.window.bounds.top + LONG(std::lround(localY))};
    HWND at = topLevelAt(screen);
    if (at != hwnd) {
      out.errorCode = "anotherWindowIsOnTopAtThePressPoint";
      out.errorMessage = "Another window is on top at that point; nothing was sent.";
      return false;
    }
    ComPtr<IUIAutomationElement> element;
    if (FAILED(automation->ElementFromPoint(screen, element.addr())) || !element) {
      out.errorCode = "canvas"; out.errorMessage = "No accessibility element answers at that point."; return false;
    }
    visitElement(element.p, out.element);
    if (DWORD(out.element.pid) != out.window.pid) { out.errorCode = "foreign_pid"; out.errorMessage = "The element at that point belongs to another process."; return false; }
    if (out.element.secure) { out.errorCode = "secure_input_active"; out.errorMessage = "The element at that point is a password field."; return false; }
    out.hasElement = true;
    return true;
  }

  out.errorCode = "bad_args";
  out.errorMessage = "Give elementIndex, winLocalPt, or focused: true.";
  return false;
}

// ──────────────────────────────────────── key chords ────────────────────────────────────────
struct KeyChord {
  std::vector<WORD> modifiers;
  WORD key = 0;
  bool valid = false;
  bool unknown = false;
  std::string unknownName;
};

static WORD vkForName(const std::string& raw) {
  std::string name;
  for (char c : raw) { if (c >= 'A' && c <= 'Z') c = char(c - 'A' + 'a'); name.push_back(c); }
  if (name.size() == 1) {
    SHORT scan = VkKeyScanW(wchar_t(name[0]));
    if (scan != -1) return WORD(scan & 0xff);
    return 0;
  }
  struct Entry { const char* name; WORD vk; };
  static const Entry kKeys[] = {
    {"enter", VK_RETURN}, {"return", VK_RETURN}, {"tab", VK_TAB}, {"escape", VK_ESCAPE}, {"esc", VK_ESCAPE},
    {"backspace", VK_BACK}, {"delete", VK_DELETE}, {"forward_delete", VK_DELETE}, {"insert", VK_INSERT}, {"help", VK_INSERT},
    {"space", VK_SPACE}, {"spacebar", VK_SPACE},
    {"up", VK_UP}, {"arrowup", VK_UP}, {"down", VK_DOWN}, {"arrowdown", VK_DOWN},
    {"left", VK_LEFT}, {"arrowleft", VK_LEFT}, {"right", VK_RIGHT}, {"arrowright", VK_RIGHT},
    {"home", VK_HOME}, {"end", VK_END}, {"pageup", VK_PRIOR}, {"page_up", VK_PRIOR}, {"pagedown", VK_NEXT}, {"page_down", VK_NEXT},
    {"shift", VK_SHIFT}, {"ctrl", VK_CONTROL}, {"control", VK_CONTROL}, {"alt", VK_MENU}, {"option", VK_MENU},
    {"meta", VK_CONTROL}, {"cmd", VK_CONTROL}, {"command", VK_CONTROL}, {"win", VK_LWIN}, {"windows", VK_LWIN}, {"super", VK_LWIN},
    {"minus", VK_OEM_MINUS}, {"equal", VK_OEM_PLUS}, {"equals", VK_OEM_PLUS}, {"plus", VK_OEM_PLUS},
    {"comma", VK_OEM_COMMA}, {"period", VK_OEM_PERIOD}, {"slash", VK_OEM_2}, {"backslash", VK_OEM_5},
    {"semicolon", VK_OEM_1}, {"quote", VK_OEM_7}, {"apostrophe", VK_OEM_7}, {"grave", VK_OEM_3}, {"backtick", VK_OEM_3},
    {"bracketleft", VK_OEM_4}, {"leftbracket", VK_OEM_4}, {"bracketright", VK_OEM_6}, {"rightbracket", VK_OEM_6},
    {"fn", 0},  // no Windows equivalent; dropped
  };
  for (const Entry& entry : kKeys) if (name == entry.name) return entry.vk;
  if (name.size() >= 2 && name[0] == 'f') {
    int number = atoi(name.c_str() + 1);
    if (number >= 1 && number <= 24) return WORD(VK_F1 + number - 1);
  }
  return 0;
}

static bool isModifierName(const std::string& name) {
  return name == "ctrl" || name == "control" || name == "alt" || name == "option" || name == "shift" ||
         name == "meta" || name == "cmd" || name == "command" || name == "win" || name == "windows" || name == "super";
}

/** "cmd+shift+t" -> [ctrl, shift] + T. On Windows mac Command means Control and an explicit win key means the Windows key. */
static KeyChord parseChord(const std::string& combo) {
  KeyChord chord;
  std::vector<std::string> pieces;
  std::string piece;
  for (char c : combo) {
    if (c == '+') { pieces.push_back(piece); piece.clear(); }
    else piece.push_back(c);
  }
  pieces.push_back(piece);
  // A trailing empty piece is the "+" key itself ("ctrl++").
  if (!pieces.empty() && pieces.back().empty() && combo.size() >= 2 && combo[combo.size() - 1] == '+' && combo[combo.size() - 2] != '+') {
    pieces.back() = "+";
  }
  std::vector<WORD> modifiers;
  WORD key = 0;
  bool sawKey = false;
  for (const std::string& raw : pieces) {
    std::string name;
    for (char c : raw) { if (c == ' ') continue; if (c >= 'A' && c <= 'Z') c = char(c - 'A' + 'a'); name.push_back(c); }
    if (name.empty()) continue;
    if (isModifierName(name)) {
      WORD vk = vkForName(name);
      if (vk && std::find(modifiers.begin(), modifiers.end(), vk) == modifiers.end()) modifiers.push_back(vk);
      continue;
    }
    if (sawKey) { chord.valid = false; chord.unknown = true; chord.unknownName = combo; return chord; }
    WORD vk = vkForName(name);
    if (!vk) { chord.unknown = true; chord.unknownName = name; return chord; }
    key = vk;
    sawKey = true;
  }
  if (!sawKey) { chord.unknown = true; chord.unknownName = combo; return chord; }
  chord.modifiers = modifiers;
  chord.key = key;
  chord.valid = true;
  return chord;
}

static void sendKey(WORD vk, bool up) {
  INPUT input{};
  input.type = INPUT_KEYBOARD;
  input.ki.wVk = vk;
  input.ki.dwFlags = up ? KEYEVENTF_KEYUP : 0;
  SendInput(1, &input, sizeof(input));
}

static void sendChord(const KeyChord& chord, int repeat) {
  for (int i = 0; i < repeat; ++i) {
    for (WORD modifier : chord.modifiers) sendKey(modifier, false);
    sendKey(chord.key, false);
    sendKey(chord.key, true);
    for (auto it = chord.modifiers.rbegin(); it != chord.modifiers.rend(); ++it) sendKey(*it, true);
    if (repeat > 1) Sleep(8);
  }
}

// ─────────────────────────────────────────── capture ───────────────────────────────────────────
static std::string base64(const std::vector<unsigned char>& data) {
  static const char table[] = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  std::string out;
  out.reserve((data.size() + 2) / 3 * 4);
  for (size_t i = 0; i < data.size(); i += 3) {
    uint32_t v = uint32_t(data[i]) << 16;
    if (i + 1 < data.size()) v |= uint32_t(data[i + 1]) << 8;
    if (i + 2 < data.size()) v |= uint32_t(data[i + 2]);
    out += table[(v >> 18) & 63];
    out += table[(v >> 12) & 63];
    out += i + 1 < data.size() ? table[(v >> 6) & 63] : '=';
    out += i + 2 < data.size() ? table[v & 63] : '=';
  }
  return out;
}

/** A 24-bit BMP of a bitmap selected into `source`; scaled when `scale` < 1. */
static bool encodeBitmap(HDC source, HBITMAP bitmap, int width, int height, double scale, std::string& outBase64,
                         int& outWidth, int& outHeight) {
  if (width <= 0 || height <= 0 || !bitmap) return false;
  int targetWidth = width, targetHeight = height;
  HDC target = CreateCompatibleDC(source);
  if (!target) return false;
  HGDIOBJ oldTarget = SelectObject(target, bitmap);
  HBITMAP scaled = nullptr;
  HDC scaleDc = nullptr;
  HGDIOBJ oldScaled = nullptr;
  if (scale > 0.05 && scale < 0.999) {
    const int scaledWidth = std::max(1, int(std::lround(width * scale)));
    const int scaledHeight = std::max(1, int(std::lround(height * scale)));
    scaleDc = CreateCompatibleDC(source);
    scaled = CreateCompatibleBitmap(source, scaledWidth, scaledHeight);
    if (scaleDc && scaled) {
      oldScaled = SelectObject(scaleDc, scaled);
      SetStretchBltMode(scaleDc, HALFTONE);
      SetBrushOrgEx(scaleDc, 0, 0, nullptr);
      StretchBlt(scaleDc, 0, 0, scaledWidth, scaledHeight, target, 0, 0, width, height, SRCCOPY);
      targetWidth = scaledWidth;
      targetHeight = scaledHeight;
    } else {
      if (scaled) DeleteObject(scaled);
      scaled = nullptr;
      if (scaleDc) { DeleteDC(scaleDc); scaleDc = nullptr; }
    }
  }
  HDC bitsDc = scaleDc ? scaleDc : target;
  HBITMAP bitsBitmap = scaled ? scaled : bitmap;

  BITMAPINFO info{};
  info.bmiHeader.biSize = sizeof(BITMAPINFOHEADER);
  info.bmiHeader.biWidth = targetWidth;
  info.bmiHeader.biHeight = -targetHeight;
  info.bmiHeader.biPlanes = 1;
  info.bmiHeader.biBitCount = 24;
  info.bmiHeader.biCompression = BI_RGB;
  const size_t stride = (size_t(targetWidth) * 3 + 3) & ~size_t(3);
  std::vector<unsigned char> pixels(stride * size_t(targetHeight));
  const bool bits = GetDIBits(bitsDc, bitsBitmap, 0, UINT(targetHeight), pixels.data(), &info, DIB_RGB_COLORS) != 0;

  if (scaled) { if (oldScaled) SelectObject(scaleDc, oldScaled); DeleteObject(scaled); DeleteDC(scaleDc); }
  if (oldTarget) SelectObject(target, oldTarget);
  DeleteDC(target);
  if (!bits) { targetWidth = 0; targetHeight = 0; return false; }

  BITMAPFILEHEADER file{};
  file.bfType = 0x4D42;
  file.bfOffBits = sizeof(BITMAPFILEHEADER) + sizeof(BITMAPINFOHEADER);
  file.bfSize = file.bfOffBits + DWORD(pixels.size());
  info.bmiHeader.biHeight = targetHeight;
  std::vector<unsigned char> bytes(size_t(file.bfSize));
  memcpy(bytes.data(), &file, sizeof(file));
  memcpy(bytes.data() + sizeof(file), &info.bmiHeader, sizeof(info.bmiHeader));
  memcpy(bytes.data() + file.bfOffBits, pixels.data(), pixels.size());
  outBase64 = base64(bytes);
  outWidth = targetWidth;
  outHeight = targetHeight;
  return true;
}

/** A 24-bit BMP of `width` x `height` at (x, y) of `source`; scaled when `scale` < 1. */
static bool grabBitmap(HDC source, int x, int y, int width, int height, double scale, std::string& outBase64,
                       int& outWidth, int& outHeight) {
  if (!source || width <= 0 || height <= 0) return false;
  HDC memory = CreateCompatibleDC(source);
  if (!memory) return false;
  HBITMAP full = CreateCompatibleBitmap(source, width, height);
  if (!full) { DeleteDC(memory); return false; }
  HGDIOBJ old = SelectObject(memory, full);
  const bool copied = BitBlt(memory, 0, 0, width, height, source, x, y, SRCCOPY | CAPTUREBLT) != FALSE;
  if (old) SelectObject(memory, old);
  bool ok = false;
  if (copied) ok = encodeBitmap(source, full, width, height, scale, outBase64, outWidth, outHeight);
  DeleteObject(full);
  DeleteDC(memory);
  return ok;
}

/** PrintWindow first (occluded windows render), then a window-DC BitBlt as the fallback. */
static bool grabWindow(HWND hwnd, const RECT& bounds, double scale, std::string& outBase64, int& outWidth, int& outHeight) {
  const int width = bounds.right - bounds.left, height = bounds.bottom - bounds.top;
  if (width <= 0 || height <= 0) return false;
  HDC screen = GetDC(nullptr);
  if (!screen) return false;
  HDC memory = CreateCompatibleDC(screen);
  HBITMAP bitmap = memory ? CreateCompatibleBitmap(screen, width, height) : nullptr;
  bool ok = false;
  if (memory && bitmap) {
    HGDIOBJ old = SelectObject(memory, bitmap);
    if (PrintWindow(hwnd, memory, PW_RENDERFULLCONTENT)) {
      ok = encodeBitmap(screen, bitmap, width, height, scale, outBase64, outWidth, outHeight);
    }
    if (old) SelectObject(memory, old);
  }
  if (bitmap) DeleteObject(bitmap);
  if (memory) DeleteDC(memory);
  ReleaseDC(nullptr, screen);
  if (ok) return true;
  HDC windowDc = GetWindowDC(hwnd);
  if (!windowDc) return false;
  ok = grabBitmap(windowDc, 0, 0, width, height, scale, outBase64, outWidth, outHeight);
  ReleaseDC(hwnd, windowDc);
  return ok;
}

static std::string dataUrl(const std::string& base64) { return "data:image/bmp;base64," + base64; }

// ─────────────────────────────────────── native methods ───────────────────────────────────────
static bool ensureAutomation(ComPtr<IUIAutomation>& automation);

static std::string probeJson() {
  const bool locked = secureDesktopActive();
  bool trusted = false, password = false;
  ComPtr<IUIAutomation> automation;
  if (ensureAutomation(automation)) {
    trusted = true;
    ComPtr<IUIAutomationElement> focused;
    BOOL secure = FALSE;
    if (SUCCEEDED(automation->GetFocusedElement(focused.addr())) && focused) focused->get_CurrentIsPassword(&secure);
    password = secure != FALSE;
  }
  return result(std::string("{\"axTrusted\":") + (trusted ? "true" : "false") +
                ",\"screenCapture\":true,\"screenLocked\":" + (locked ? "true" : "false") +
                ",\"secureInput\":" + ((locked || password) ? "true" : "false") + "}");
}

static bool ensureAutomation(ComPtr<IUIAutomation>& automation) {
  if (!ensureCom()) return false;
  return SUCCEEDED(CoCreateInstance(kCuiAutomation, nullptr, CLSCTX_INPROC_SERVER, IID_PPV_ARGS(automation.addr()))) && automation;
}

static std::string captureWindowJson(const json::Value& params) {
  DpiScope dpi;
  HWND hwnd = nullptr;
  std::string code, message;
  if (!windowFromParams(params, &hwnd, code, message)) return error(code.c_str(), message);
  WindowInfo window;
  if (!describeWindow(hwnd, window)) return error("window_not_in_app", "The window no longer exists.");
  if (!window.queryable) return error("elevated_target", "The window's process cannot be inspected (elevated or another user).");
  const std::string requested = params.str("bundleId");
  if (!requested.empty() && window.bundleId != requested) {
    return error("foreign_pid", "The window belongs to " + window.bundleId + ", not " + requested + ".");
  }
  double scale = params.num("scale", 1);
  if (scale <= 0.05) scale = 1;
  const RECT bounds = window.bounds;
  std::string image;
  int width = 0, height = 0;
  if (!grabWindow(hwnd, bounds, scale, image, width, height)) return error("capture_failed", "Windows window capture failed.");

  std::vector<LiveElement> live;
  ComPtr<IUIAutomation> automation;
  const bool walked = ensureAutomation(automation) && walkWindow(automation.p, hwnd, live);
  unsigned long long summaryId = 0;
  std::string elements = "[]";
  if (walked) {
    rememberSummary(hwnd, live);
    summaryId = g_summaries[hwnd].summaryId;
    elements = "[";
    for (size_t i = 0; i < live.size(); ++i) {
      if (i) elements += ",";
      elements += describeElementJson(live[i], int(i));
    }
    elements += "]";
  }
  std::string out = "{\"dataUrl\":" + json::quote(dataUrl(image));
  out += ",\"width\":" + std::to_string(width) + ",\"height\":" + std::to_string(height);
  out += ",\"frameWidth\":" + std::to_string(bounds.right - bounds.left) + ",\"frameHeight\":" + std::to_string(bounds.bottom - bounds.top);
  out += ",\"scaleFactor\":1,\"jpegQuality\":0.75";
  out += ",\"windowId\":" + json::number((long long)(uintptr_t)hwnd);
  out += ",\"bundleId\":" + json::quote(window.bundleId);
  out += ",\"summaryId\":" + std::to_string(summaryId);
  out += ",\"axTrusted\":"; out += walked ? "true" : "false";
  out += ",\"elements\":" + elements;
  out += ",\"bounds\":{\"x\":" + std::to_string(bounds.left) + ",\"y\":" + std::to_string(bounds.top) +
         ",\"width\":" + std::to_string(bounds.right - bounds.left) + ",\"height\":" + std::to_string(bounds.bottom - bounds.top) + "}}";
  return result(out);
}

static std::string captureScreenJson(const json::Value& params) {
  DpiScope dpi;
  int x = 0, y = 0, width = GetSystemMetrics(SM_CXSCREEN), height = GetSystemMetrics(SM_CYSCREEN);
  if (params.has("region")) {
    const json::Value* region = params.find("region");
    if (!region || region->type != json::Value::OBJECT) return error("bad_args", "region must be an object.");
    x = int(region->num("x", 0)); y = int(region->num("y", 0));
    width = int(region->num("width", width)); height = int(region->num("height", height));
  }
  double scale = params.num("scale", 1);
  if (scale <= 0.05) scale = 1;
  HDC dc = GetDC(nullptr);
  if (!dc) return error("capture_failed", "Windows screen capture failed.");
  std::string image; int outWidth = 0, outHeight = 0;
  const bool ok = grabBitmap(dc, x, y, width, height, scale, image, outWidth, outHeight);
  ReleaseDC(nullptr, dc);
  if (!ok) return error("capture_failed", "Windows screen capture failed.");
  std::string out = "{\"dataUrl\":" + json::quote(dataUrl(image));
  out += ",\"width\":" + std::to_string(outWidth) + ",\"height\":" + std::to_string(outHeight);
  out += ",\"frameWidth\":" + std::to_string(width) + ",\"frameHeight\":" + std::to_string(height);
  out += ",\"scaleFactor\":1,\"jpegQuality\":0.75,\"excludedBundleIds\":[],\"displayId\":" + json::number((long long)params.num("displayId", 0));
  out += ",\"bounds\":{\"x\":" + std::to_string(x) + ",\"y\":" + std::to_string(y) + ",\"width\":" + std::to_string(width) + ",\"height\":" + std::to_string(height) + "}}";
  return result(out);
}

static std::string listWindowsJson(const json::Value& params) {
  EnumContext context;
  context.filter = params.str("bundleId");
  EnumWindows(enumWindowProc, LPARAM(&context));
  return result(windowsJson(context.windows));
}

static std::string listDisplaysJson() {
  struct Display { RECT bounds; bool primary; };
  std::vector<Display> displays;
  EnumDisplayMonitors(nullptr, nullptr, [](HMONITOR monitor, HDC, LPRECT, LPARAM param) -> BOOL {
    std::vector<Display>* out = reinterpret_cast<std::vector<Display>*>(param);
    MONITORINFO info{};
    info.cbSize = sizeof(info);
    if (GetMonitorInfoW(monitor, &info)) out->push_back(Display{info.rcMonitor, (info.dwFlags & MONITORINFOF_PRIMARY) != 0});
    return TRUE;
  }, LPARAM(&displays));
  if (displays.empty()) return result("{\"displays\":[]}");
  const double scale = double(GetDpiForSystem()) / 96.0;
  std::string out = "{\"displays\":[";
  for (size_t i = 0; i < displays.size(); ++i) {
    if (i) out += ",";
    const RECT& r = displays[i].bounds;
    out += "{\"displayId\":" + std::to_string(i + 1) + ",\"primary\":";
    out += displays[i].primary ? "true" : "false";
    out += ",\"bounds\":{\"x\":" + std::to_string(r.left) + ",\"y\":" + std::to_string(r.top) +
           ",\"width\":" + std::to_string(r.right - r.left) + ",\"height\":" + std::to_string(r.bottom - r.top) + "}";
    out += ",\"scaleFactor\":" + json::number(scale) + "}";
  }
  out += "]}";
  return result(out);
}

static std::string axClickJson(const json::Value& params) {
  DpiScope dpi;
  ComPtr<IUIAutomation> automation;
  if (!ensureAutomation(automation)) return error("ax_untrusted_cannot_verify", "UI Automation is unavailable.");
  TargetResolution target;
  if (!resolveTarget(automation.p, params, true, target)) {
    if (target.errorCode == "bad_args") return error("invalid_params", target.errorMessage);
    return unsupported(target.errorCode.c_str(), target.extra);
  }
  if (!target.hasElement) return unsupported("canvas");
  if (!target.element.enabled) return unsupported("element_disabled");
  if (target.element.secure) return unsupported("secure_input_active");
  if (params.boolean("dryRun", false)) return result("{\"outcome\":\"dryRun\",\"delivered\":false}");
  int count = int(params.num("count", 1));
  if (count < 1 || count > 3) count = 1;
  IUIAutomationElement* element = target.element.element.p;
  // The ladder: Invoke, then Toggle (a check box), then SelectionItem (a row / tab). Nothing falls through to a raw click.
  ComPtr<IUIAutomationInvokePattern> invoke;
  if (SUCCEEDED(element->GetCurrentPatternAs(UIA_InvokePatternId, IID_PPV_ARGS(invoke.addr()))) && invoke) {
    for (int i = 0; i < count; ++i) {
      if (FAILED(invoke->Invoke())) return unsupported("ax_press_failed");
      if (count > 1) Sleep(40);
    }
    return result("{\"outcome\":\"ok\",\"delivered\":true,\"how\":\"uia\",\"pattern\":\"invoke\",\"role\":" +
                  json::quote(target.element.role) + "}");
  }
  ComPtr<IUIAutomationTogglePattern> toggle;
  if (SUCCEEDED(element->GetCurrentPatternAs(UIA_TogglePatternId, IID_PPV_ARGS(toggle.addr()))) && toggle) {
    for (int i = 0; i < count; ++i) {
      if (FAILED(toggle->Toggle())) return unsupported("ax_press_failed");
      if (count > 1) Sleep(40);
    }
    return result("{\"outcome\":\"ok\",\"delivered\":true,\"how\":\"uia\",\"pattern\":\"toggle\",\"role\":" +
                  json::quote(target.element.role) + "}");
  }
  ComPtr<IUIAutomationSelectionItemPattern> selection;
  if (SUCCEEDED(element->GetCurrentPatternAs(UIA_SelectionItemPatternId, IID_PPV_ARGS(selection.addr()))) && selection) {
    if (FAILED(selection->Select())) return unsupported("ax_press_failed");
    return result("{\"outcome\":\"ok\",\"delivered\":true,\"how\":\"uia\",\"pattern\":\"selectionItem\",\"role\":" +
                  json::quote(target.element.role) + "}");
  }
  return unsupported("canvas", ",\"role\":" + json::quote(target.element.role));
}

static std::string axTypeJson(const json::Value& params) {
  DpiScope dpi;
  const std::string text = params.str("text");
  if (text.empty()) return error("invalid_params", "text must be a non-empty string.");
  const std::string mode = params.str("mode", "insert");
  ComPtr<IUIAutomation> automation;
  if (!ensureAutomation(automation)) return error("ax_untrusted_cannot_verify", "UI Automation is unavailable.");
  TargetResolution target;
  if (!resolveTarget(automation.p, params, true, target)) {
    if (target.errorCode == "bad_args") return error("invalid_params", target.errorMessage);
    return unsupported(target.errorCode.c_str(), target.extra);
  }
  if (!target.hasElement) return unsupported("no_text_target");
  if (!target.element.enabled) return unsupported("element_disabled");
  if (target.element.secure) return unsupported("secure_input_active");
  IUIAutomationElement* element = target.element.element.p;
  ComPtr<IUIAutomationValuePattern> value;
  if (FAILED(element->GetCurrentPatternAs(UIA_ValuePatternId, IID_PPV_ARGS(value.addr()))) || !value) {
    return unsupported("no_text_target", ",\"role\":" + json::quote(target.element.role));
  }
  BOOL readOnly = FALSE;
  value->get_CurrentIsReadOnly(&readOnly);
  if (readOnly) return unsupported("text_not_writable");
  BSTR current = nullptr;
  value->get_CurrentValue(&current);
  const std::wstring existing = current ? std::wstring(current, SysStringLen(current)) : std::wstring();
  if (current) SysFreeString(current);
  std::wstring wanted;
  if (mode == "replace") wanted = toWide(text);
  else {
    // Insert at the caret is not expressible through ValuePattern; only an appended write is honest. The service's
    // no_focused_text fallback then types through the raw rung, which follows the real caret.
    BOOL focused = FALSE;
    element->get_CurrentHasKeyboardFocus(&focused);
    if (!focused) return unsupported("no_focused_text", ",\"role\":" + json::quote(target.element.role));
    wanted = existing + toWide(text);
  }
  BSTR write = SysAllocStringLen(wanted.data(), UINT(wanted.size()));
  const HRESULT written = value->SetValue(write);
  SysFreeString(write);
  if (FAILED(written)) return unsupported("text_not_writable");
  BSTR after = nullptr;
  value->get_CurrentValue(&after);
  const std::wstring now = after ? std::wstring(after, SysStringLen(after)) : std::wstring();
  if (after) SysFreeString(after);
  if (now == wanted) return result("{\"outcome\":\"ok\",\"delivered\":true,\"how\":\"uia\",\"text\":" + json::quote(text) + ",\"verified\":true}");
  if (now == existing) return result("{\"outcome\":\"ineffective\",\"reasonCode\":\"text_unchanged\",\"delivered\":false,\"verified\":true}");
  if (wanted.size() >= now.size() && wanted.compare(0, now.size(), now) == 0) {
    return result("{\"outcome\":\"ineffective\",\"reasonCode\":\"partial_delivery\",\"deliveredPrefixChars\":" +
                  std::to_string(now.size()) + ",\"delivered\":false}");
  }
  return result("{\"outcome\":\"ineffective\",\"reasonCode\":\"text_mismatch\",\"delivered\":false}");
}

static std::string axKeyJson(const json::Value& params) {
  DpiScope dpi;
  const std::string combo = params.str("combo");
  if (combo.empty()) return error("invalid_params", "combo is required.");
  const KeyChord chord = parseChord(combo);
  if (!chord.valid) return unsupported(chord.unknown ? "key_not_mapped" : "bad_args");
  ComPtr<IUIAutomation> automation;
  if (!ensureAutomation(automation)) return error("ax_untrusted_cannot_verify", "UI Automation is unavailable.");
  TargetResolution target;
  if (!resolveTarget(automation.p, params, true, target)) {
    if (target.errorCode == "bad_args") {
      // axKey may legitimately target the app's focused element without a point; the service always sends one of
      // elementIndex / winLocalPt / focused, so a missing target is an argument error.
      return unsupported("bad_args");
    }
    return unsupported(target.errorCode.c_str(), target.extra);
  }
  if (!target.hasElement) return unsupported("no_focused_element");
  if (!target.element.enabled) return unsupported("element_disabled");
  if (target.element.secure) return unsupported("secure_input_active");
  if (FAILED(target.element.element->SetFocus())) return unsupported("focus_refused");
  int repeat = int(params.num("repeat", 1));
  if (repeat < 1) repeat = 1;
  if (repeat > 32) repeat = 32;
  sendChord(chord, repeat);
  return result("{\"outcome\":\"ok\",\"delivered\":true,\"how\":\"uia\",\"keyboard\":\"focused\",\"role\":" +
                json::quote(target.element.role) + "}");
}

static std::string axScrollJson(const json::Value& params) {
  DpiScope dpi;
  const double dy = params.num("dy", 0);
  if (params.has("dx") && params.num("dx", 0) != 0) return unsupported("horizontal_scroll");
  ComPtr<IUIAutomation> automation;
  if (!ensureAutomation(automation)) return error("ax_untrusted_cannot_verify", "UI Automation is unavailable.");
  TargetResolution target;
  if (!resolveTarget(automation.p, params, true, target)) {
    if (target.errorCode == "bad_args") return error("invalid_params", target.errorMessage);
    return unsupported(target.errorCode.c_str(), target.extra);
  }
  if (!target.hasElement) return unsupported("canvas");
  IUIAutomationElement* element = target.element.element.p;
  ComPtr<IUIAutomationScrollPattern> scroll;
  if (FAILED(element->GetCurrentPatternAs(UIA_ScrollPatternId, IID_PPV_ARGS(scroll.addr()))) || !scroll) {
    // The scrollable ancestor is where a wheel would act.
    ComPtr<IUIAutomationTreeWalker> walker;
    ComPtr<IUIAutomationElement> current;
    current.p = element; current.p->AddRef();
    for (int depth = 0; depth < 4 && !scroll; ++depth) {
      if (FAILED(automation->get_ControlViewWalker(walker.addr())) || !walker) break;
      ComPtr<IUIAutomationElement> parent;
      if (FAILED(walker->GetParentElement(current.p, parent.addr())) || !parent) break;
      current.p = parent.detach();
      ComPtr<IUIAutomationScrollPattern> candidate;
      if (SUCCEEDED(current->GetCurrentPatternAs(UIA_ScrollPatternId, IID_PPV_ARGS(candidate.addr()))) && candidate) {
        scroll.p = candidate.detach();
      }
    }
  }
  if (!scroll) return unsupported("canvas");
  BOOL canVertical = FALSE;
  scroll->get_CurrentVerticallyScrollable(&canVertical);
  if (!canVertical) return unsupported("scrollbar_unchanged");
  double before = 0;
  scroll->get_CurrentVerticalScrollPercent(&before);
  if (before < 0) before = 0;
  double wanted = before + dy * 5.0;
  if (wanted < 0) wanted = 0;
  if (wanted > 100) wanted = 100;
  if (FAILED(scroll->SetScrollPercent(-1.0, wanted))) return unsupported("scrollbar_unchanged");
  double after = before;
  scroll->get_CurrentVerticalScrollPercent(&after);
  if (std::fabs(after - before) < 0.01) {
    return result("{\"outcome\":\"ineffective\",\"reasonCode\":\"scrollbar_unchanged\",\"atLimit\":true,\"delivered\":false}");
  }
  return result("{\"outcome\":\"ok\",\"delivered\":true,\"how\":\"uia\",\"verticalPercent\":" + json::number(after) + "}");
}

// ───────────────────────────────────────── raw input ─────────────────────────────────────────
static DWORD foregroundPid() {
  HWND hwnd = GetForegroundWindow();
  DWORD pid = 0;
  if (hwnd) GetWindowThreadProcessId(hwnd, &pid);
  return pid;
}

static std::string rawClickJson(const json::Value& params) {
  DpiScope dpi;
  DWORD windowPid = 0;
  double screenX = params.num("screenPt", 0), screenY = 0;
  if (params.has("screenPt")) {
    const json::Value* point = params.find("screenPt");
    if (!point || point->type != json::Value::ARRAY || point->items.size() != 2) return error("invalid_params", "screenPt must be [x, y].");
    screenX = point->items[0].n; screenY = point->items[1].n;
  } else if (params.has("winLocalPt")) {
    HWND hwnd = nullptr; std::string code, message;
    if (!windowFromParams(params, &hwnd, code, message)) return error(code.c_str(), message);
    WindowInfo info;
    if (!describeWindow(hwnd, info)) return error("window_not_in_app", "The window no longer exists.");
    const json::Value* point = params.find("winLocalPt");
    if (!point || point->type != json::Value::ARRAY || point->items.size() != 2) return error("invalid_params", "winLocalPt must be [x, y].");
    screenX = info.bounds.left + point->items[0].n; screenY = info.bounds.top + point->items[1].n;
    windowPid = info.pid;
    if (!checkOwnership(info, params.str("bundleId"), code, message)) return unsupported(code.c_str());
  } else {
    return error("invalid_params", "rawClick requires screenPt or winLocalPt.");
  }
  if (secureDesktopActive()) return unsupported("screen_locked");
  POINT point{ LONG(std::lround(screenX)), LONG(std::lround(screenY)) };
  HWND at = topLevelAt(point);
  if (!at) return unsupported("unattributed_window");
  DWORD atPid = 0;
  GetWindowThreadProcessId(at, &atPid);
  if (windowPid && atPid != windowPid) return unsupported("anotherWindowIsOnTopAtThePressPoint");
  if (!targetProcessQueryable(atPid)) return unsupported("elevated_target");
  std::string button = params.str("button", "left");
  int count = int(params.num("count", 1));
  if (count < 1 || count > 3) count = 1;
  DWORD down = MOUSEEVENTF_LEFTDOWN, up = MOUSEEVENTF_LEFTUP;
  if (button == "right") { down = MOUSEEVENTF_RIGHTDOWN; up = MOUSEEVENTF_RIGHTUP; }
  else if (button == "middle") { down = MOUSEEVENTF_MIDDLEDOWN; up = MOUSEEVENTF_MIDDLEUP; }
  SetCursorPos(point.x, point.y);
  for (int i = 0; i < count; ++i) {
    mouse_event(down, 0, 0, 0, 0);
    mouse_event(up, 0, 0, 0, 0);
    if (count > 1) Sleep(40);
  }
  return result("{\"outcome\":\"ok\",\"delivered\":true,\"how\":\"cgevent\",\"count\":" + std::to_string(count) + "}");
}

static std::string rawTypeJson(const json::Value& params) {
  DpiScope dpi;
  const std::string text = params.str("text");
  if (text.empty()) return error("invalid_params", "text is required.");
  if (secureDesktopActive()) return unsupported("screen_locked");
  const std::wstring wide = toWide(text);
  if (wide.size() > 10000) return error("invalid_params", "text is limited to 10000 UTF-16 units per call.");
  if (params.has("frontPid")) {
    DWORD expected = DWORD(params.num("frontPid", 0));
    if (expected && foregroundPid() != expected) {
      return result("{\"outcome\":\"unsupported\",\"reasonCode\":\"delivery_focus_check_failed\",\"blocked\":true,\"delivered\":false}");
    }
  }
  ULONG sent = 0;
  for (wchar_t unit : wide) {
    INPUT input{};
    input.type = INPUT_KEYBOARD;
    input.ki.wScan = unit;
    input.ki.dwFlags = KEYEVENTF_UNICODE;
    SendInput(1, &input, sizeof(input));
    input.ki.dwFlags = KEYEVENTF_UNICODE | KEYEVENTF_KEYUP;
    SendInput(1, &input, sizeof(input));
    ++sent;
  }
  return result("{\"outcome\":\"ok\",\"delivered\":true,\"typed\":" + std::to_string(sent) + ",\"total\":" +
                std::to_string(wide.size()) + ",\"how\":\"cgevent\"}");
}

static std::string rawKeyJson(const json::Value& params) {
  DpiScope dpi;
  const std::string combo = params.str("combo");
  if (combo.empty()) return error("invalid_params", "combo is required.");
  const KeyChord chord = parseChord(combo);
  if (!chord.valid) return result("{\"outcome\":\"unsupported\",\"reasonCode\":\"key_not_mapped\",\"blocked\":true,\"delivered\":false}");
  if (secureDesktopActive()) return unsupported("screen_locked");
  if (params.has("windowId") && params.has("bundleId")) {
    HWND hwnd = nullptr; std::string code, message;
    if (!windowFromParams(params, &hwnd, code, message)) return unsupported(code.c_str());
    WindowInfo info;
    if (!describeWindow(hwnd, info)) return unsupported("window_not_in_app");
    if (!checkOwnership(info, params.str("bundleId"), code, message)) return unsupported(code.c_str());
    if (info.pid && foregroundPid() != info.pid) return unsupported("anotherWindowIsOnTopAtThePressPoint");
  } else if (params.has("frontPid")) {
    DWORD expected = DWORD(params.num("frontPid", 0));
    if (expected && foregroundPid() != expected) return unsupported("delivery_focus_check_failed");
  }
  int repeat = int(params.num("repeat", 1));
  if (repeat < 1) repeat = 1;
  if (repeat > 32) repeat = 32;
  sendChord(chord, repeat);
  return result("{\"outcome\":\"ok\",\"delivered\":true,\"pressed\":" + std::to_string(repeat) + ",\"how\":\"cgevent\"}");
}

static std::string rawWheelJson(const json::Value& params) {
  DpiScope dpi;
  if (secureDesktopActive()) return unsupported("screen_locked");
  const double delta = params.num("delta", 0);
  if (!(std::fabs(delta) > 0.0)) return error("invalid_params", "delta is required.");
  const bool horizontal = params.boolean("horizontal", false);
  int times = int(params.num("times", 1));
  if (times < 1) times = 1;
  if (times > 20) times = 20;
  const double perNotch = params.num("delta", delta);
  const long notches = std::lround(perNotch);
  if (notches == 0) return error("invalid_params", "delta must round to at least one notch.");
  if (params.has("windowId")) {
    HWND hwnd = nullptr; std::string code, message;
    if (!windowFromParams(params, &hwnd, code, message)) return error(code.c_str(), message);
    WindowInfo info;
    if (describeWindow(hwnd, info)) {
      POINT cursor{};
      GetCursorPos(&cursor);
      HWND at = topLevelAt(cursor);
      if (at != hwnd) return unsupported("anotherWindowIsOnTopAtThePressPoint");
    }
  }
  const DWORD flag = horizontal ? MOUSEEVENTF_HWHEEL : MOUSEEVENTF_WHEEL;
  for (int i = 0; i < times; ++i) {
    mouse_event(flag, 0, 0, DWORD(LONG(notches) * WHEEL_DELTA), 0);
    if (times > 1) Sleep(10);
  }
  return result("{\"outcome\":\"ok\",\"delivered\":true,\"horizontal\":" + std::string(horizontal ? "true" : "false") +
                ",\"notches\":" + std::to_string(notches) + "}");
}

static std::string dragJson(const json::Value& params) {
  DpiScope dpi;
  if (secureDesktopActive()) return unsupported("screen_locked");
  const json::Value* points = params.find("points");
  if (!points || points->type != json::Value::ARRAY || points->items.size() < 2 || points->items.size() > 22) {
    return error("invalid_params", "points must contain 2-22 {screenPt} vertices.");
  }
  std::vector<POINT> vertices;
  for (const json::Value& vertex : points->items) {
    const json::Value* screen = vertex.find("screenPt");
    if (!screen || screen->type != json::Value::ARRAY || screen->items.size() != 2) return error("invalid_params", "Each point needs screenPt [x, y].");
    vertices.push_back(POINT{LONG(std::lround(screen->items[0].n)), LONG(std::lround(screen->items[1].n))});
  }
  const POINT start = vertices.front();
  HWND at = topLevelAt(start);
  if (!at) return unsupported("unattributed_window");
  WindowInfo info;
  if (!describeWindow(at, info)) return unsupported("window_not_in_app");
  std::string code, message;
  if (!checkOwnership(info, params.str("bundleId"), code, message)) return unsupported(code.c_str());
  std::string button = params.str("button", "left");
  DWORD down = MOUSEEVENTF_LEFTDOWN, up = MOUSEEVENTF_LEFTUP;
  if (button == "right") { down = MOUSEEVENTF_RIGHTDOWN; up = MOUSEEVENTF_RIGHTUP; }
  else if (button == "middle") { down = MOUSEEVENTF_MIDDLEDOWN; up = MOUSEEVENTF_MIDDLEUP; }

  SetCursorPos(start.x, start.y);
  mouse_event(down, 0, 0, 0, 0);
  int steps = 0;
  for (size_t i = 1; i < vertices.size(); ++i) {
    const POINT from = vertices[i - 1], to = vertices[i];
    const double distance = std::hypot(double(to.x - from.x), double(to.y - from.y));
    int segment = std::max(2, std::min(24, int(distance / 24.0) + 2));
    if (steps + segment > 60) segment = std::max(1, 60 - steps);
    for (int s = 1; s <= segment; ++s) {
      const double t = double(s) / double(segment);
      SetCursorPos(int(std::lround(from.x + (to.x - from.x) * t)), int(std::lround(from.y + (to.y - from.y) * t)));
      Sleep(8);
      ++steps;
    }
    if (steps >= 60) break;
  }
  mouse_event(up, 0, 0, 0, 0);
  return result("{\"outcome\":\"ok\",\"delivered\":true,\"how\":\"cgevent\",\"steps\":" + std::to_string(steps) +
                ",\"verified\":false,\"readback\":\"unavailable\"}");
}

static std::string focusWindowJson(const json::Value& params) {
  DpiScope dpi;
  HWND hwnd = nullptr;
  std::string code, message;
  if (!windowFromParams(params, &hwnd, code, message)) return error(code.c_str(), message);
  WindowInfo info;
  if (!describeWindow(hwnd, info)) return error("window_not_in_app", "The window no longer exists.");
  if (!checkOwnership(info, params.str("bundleId"), code, message)) return error("app_not_granted", message);
  HWND foreground = GetForegroundWindow();
  DWORD foregroundOwner = 0;
  if (foreground) GetWindowThreadProcessId(foreground, &foregroundOwner);
  if (foregroundOwner == info.pid) return unsupported("app_is_frontmost");
  if (IsIconic(hwnd)) ShowWindow(hwnd, SW_RESTORE);
  SetForegroundWindow(hwnd);
  SetFocus(hwnd);
  return result("{\"outcome\":\"ok\",\"focused\":true,\"window_id\":" + json::number((long long)(uintptr_t)hwnd) + "}");
}

static std::string frontmostJson() {
  HWND hwnd = GetForegroundWindow();
  if (!hwnd) return result("{\"pid\":0,\"bundleId\":null}");
  DWORD pid = 0;
  GetWindowThreadProcessId(hwnd, &pid);
  const std::string bundle = bundleIdForPid(pid);
  return result("{\"pid\":" + json::number((long long)pid) + ",\"bundleId\":" +
                (bundle.empty() ? "null" : json::quote(bundle)) + "}");
}

static std::string listAppsJson() {
  EnumContext context;
  EnumWindows(enumWindowProc, LPARAM(&context));
  std::map<std::string, WindowInfo> apps;
  for (const WindowInfo& window : context.windows) apps.emplace(window.bundleId, window);
  std::string out = "{\"apps\":[";
  bool first = true;
  for (const auto& entry : apps) {
    if (!first) out += ",";
    first = false;
    out += "{\"bundleId\":" + json::quote(entry.first) + ",\"displayName\":" + json::quote(toUtf8(entry.second.title)) +
           ",\"pid\":" + json::number((long long)entry.second.pid) + ",\"executable\":" + json::quote(entry.second.executable) + "}";
  }
  out += "]}";
  return result(out);
}

static std::string menuJson(const json::Value& params) {
  // Windows exposes menu bars through UIA as MenuItem elements; app_menu's macOS path semantics (press a leaf item by
  // title) are not implemented here. Refuse explicitly instead of opening a menu that would take the foreground.
  return result("{\"outcome\":\"unsupported\",\"reasonCode\":\"feature_unavailable\",\"blocked\":true,"
                "\"message\":" + json::quote(params.str("mode") == "list" ? "The Windows driver does not read native menu bars." : "The Windows driver does not press native menu items.") + "}");
}

static std::string call_native(const char* method, const char* paramsText) {
  json::Value params;
  if (!json::parse(paramsText && *paramsText ? paramsText : "{}", params)) return error("invalid_params", "params must be a JSON object.");
  if (params.type != json::Value::OBJECT) return error("invalid_params", "params must be a JSON object.");
  const std::string name(method ? method : "");
  if (name == "probe" || name == "axProbe") return probeJson();
  if (name == "cursorPosition") { POINT point{}; GetCursorPos(&point); return result("{\"x\":" + std::to_string(point.x) + ",\"y\":" + std::to_string(point.y) + "}"); }
  if (name == "listDisplays") return listDisplaysJson();
  if (name == "listWindows") return listWindowsJson(params);
  if (name == "listApps") return listAppsJson();
  if (name == "frontmostApp") return frontmostJson();
  if (name == "focusWindow") return focusWindowJson(params);
  if (name == "captureScreen") return captureScreenJson(params);
  if (name == "captureWindow") return captureWindowJson(params);
  if (name == "rawClick") return rawClickJson(params);
  if (name == "rawType" || name == "hidType") return rawTypeJson(params);
  if (name == "rawKey" || name == "hidKey") return rawKeyJson(params);
  if (name == "rawWheel") return rawWheelJson(params);
  if (name == "drag") return dragJson(params);
  if (name == "axClick") return axClickJson(params);
  if (name == "axType") return axTypeJson(params);
  if (name == "axKey") return axKeyJson(params);
  if (name == "axScroll") return axScrollJson(params);
  if (name == "menu") return menuJson(params);
  if (name == "hidMouseDown") { mouse_event(MOUSEEVENTF_LEFTDOWN, 0, 0, 0, 0); return result("{\"delivered\":true}"); }
  if (name == "hidMouseUp") { mouse_event(MOUSEEVENTF_LEFTUP, 0, 0, 0, 0); return result("{\"delivered\":true}"); }
  if (name == "hidKeyAbort") {
    sendKey(VK_SHIFT, true); sendKey(VK_CONTROL, true); sendKey(VK_MENU, true); sendKey(VK_LWIN, true);
    mouse_event(MOUSEEVENTF_LEFTUP, 0, 0, 0, 0); mouse_event(MOUSEEVENTF_RIGHTUP, 0, 0, 0, 0); mouse_event(MOUSEEVENTF_MIDDLEUP, 0, 0, 0, 0);
    return result("{\"aborted\":true}");
  }
  return error("unsupported", "This Win32 native driver does not implement the requested computer-use operation.");
}

static std::string error(const char* code, const std::string& message) {
  return std::string("{\"ok\":false,\"error\":{\"code\":") + json::quote(code) + ",\"message\":" + json::quote(message) + "}}";
}

static std::string result(const std::string& payload) { return "{\"ok\":true,\"result\":" + payload + "}"; }

// ─────────────────────────────────────────── N-API glue ───────────────────────────────────────────
static napi_value call(napi_env env, napi_callback_info info) {
  size_t argc = 2;
  napi_value argv[2];
  if (napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr) != napi_ok || argc < 2) {
    napi_throw_type_error(env, nullptr, "call(method, paramsJson) takes two strings");
    return nullptr;
  }
  size_t methodLength = 0, paramsLength = 0;
  napi_get_value_string_utf8(env, argv[0], nullptr, 0, &methodLength);
  napi_get_value_string_utf8(env, argv[1], nullptr, 0, &paramsLength);
  std::string method(methodLength + 1, '\0'), params(paramsLength + 1, '\0');
  napi_get_value_string_utf8(env, argv[0], method.data(), method.size(), &methodLength);
  napi_get_value_string_utf8(env, argv[1], params.data(), params.size(), &paramsLength);
  method.resize(methodLength);
  params.resize(paramsLength);
  const std::string answer = call_native(method.c_str(), params.c_str());
  napi_value output;
  napi_create_string_utf8(env, answer.c_str(), answer.size(), &output);
  return output;
}

extern "C" __declspec(dllexport) napi_value napi_register_module_v1(napi_env env, napi_value exports) {
  napi_value function;
  napi_create_function(env, "call", NAPI_AUTO_LENGTH, call, nullptr, &function);
  napi_set_named_property(env, exports, "call", function);
  return exports;
}
