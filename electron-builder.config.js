'use strict';

// Installer configuration used by scripts/build.js.
const path = require('node:path');

const icons = path.join(__dirname, 'build');

module.exports = {
  appId: 'com.matubyte.matuview',
  productName: 'MatuView',
  copyright: `Copyright © ${new Date().getFullYear()} MatuByte S.A.S.`,
  executableName: 'matuview',
  electronVersion: require('electron/package.json').version,
  asar: true,
  npmRebuild: false,
  nodeGypRebuild: false,
  buildDependenciesFromSource: false,
  publish: null,
  // The newer AppImage runtime does not require libfuse2 on the target system.
  toolsets: { appimage: '1.0.3' },
  files: ['package.json', 'src/**/*', 'node_modules/**/*'],
  asarUnpack: ['src/main/services/input/wayland-portal.py', 'src/renderer/assets/icon.png', 'node_modules/@koromix/**/*.node'],
  electronFuses: {
    runAsNode: false,
    enableNodeOptionsEnvironmentVariable: false,
    enableNodeCliInspectArguments: false,
    onlyLoadAppFromAsar: true,
  },
  win: {
    target: [{ target: 'nsis', arch: ['x64'] }],
    executableName: 'MatuView',
    icon: path.join(icons, 'icon.ico'),
    artifactName: 'MatuView-Setup-${version}-${arch}.${ext}',
    legalTrademarks: 'MatuByte S.A.S.',
    signExecutable: false,
  },
  nsis: {
    oneClick: false,
    perMachine: false,
    allowToChangeInstallationDirectory: true,
    createDesktopShortcut: true,
    createStartMenuShortcut: true,
    shortcutName: 'MatuView',
    uninstallDisplayName: 'MatuView',
    installerIcon: path.join(icons, 'icon.ico'),
    uninstallerIcon: path.join(icons, 'icon.ico'),
    deleteAppDataOnUninstall: false,
  },
  linux: {
    target: ['AppImage', 'deb'],
    icon: path.join(icons, 'icon.png'),
    category: 'Network',
    vendor: 'MatuByte S.A.S.',
    maintainer: 'MatuByte S.A.S.',
    synopsis: 'Software de acceso y asistencia remota',
    desktop: { entry: { Name: 'MatuView', StartupWMClass: 'matuview' } },
    syncDesktopName: false,
  },
  appImage: { artifactName: 'MatuView-${version}-${arch}.${ext}' },
  deb: {
    artifactName: 'matuview_${version}_${arch}.${ext}',
    packageCategory: 'net',
    recommends: ['python3-gi'],
  },
};
