// Names the installer, the packaged executable, and Windows taskbar registration share.
// app/package.json owns the version; app/scripts/win-installer.mjs builds the setup program.
const PRODUCT_NAME = "Agentic Studio";
const PUBLISHER = "Agentic Studio";
// Windows AppUserModelID. main.cjs registers the same value and the installer records it,
// so taskbar grouping, notifications, and the Start Menu shortcut agree.
const APP_ID = "AgenticStudio.Desktop";
// The folder under %APPDATA% (and ~/Library/Application Support) that holds sessions,
// preferences, and sign-ins. It predates the Agentic Studio rename and deliberately does
// not follow PRODUCT_NAME: keeping it means an upgrade finds the user's data, and the
// uninstaller deletes the real folder instead of an empty new one.
const DATA_DIR_NAME = "OpenClaude Desktop";
const EXE_NAME = `${PRODUCT_NAME}.exe`;

module.exports = { PRODUCT_NAME, PUBLISHER, APP_ID, DATA_DIR_NAME, EXE_NAME };
