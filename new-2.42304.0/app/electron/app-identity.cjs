// Names the installer, the packaged executable, and Windows taskbar registration share.
// app/package.json owns the version; app/scripts/win-installer.mjs builds the setup program.
const PRODUCT_NAME = "OpenClaude Desktop";
const PUBLISHER = "OpenClaude";
// Windows AppUserModelID. main.cjs registers the same value and the installer records it,
// so taskbar grouping, notifications, and the Start Menu shortcut agree.
const APP_ID = "OpenClaude.Desktop";
const EXE_NAME = `${PRODUCT_NAME}.exe`;

module.exports = { PRODUCT_NAME, PUBLISHER, APP_ID, EXE_NAME };
