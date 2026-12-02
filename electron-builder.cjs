const { updateRepository } = require('./package.json');

module.exports = {
  appId: 'com.syzer.router',
  productName: 'Syzer Router',
  directories: { output: 'dist', buildResources: 'electron' },
  files: ['electron/**', 'renderer/**', 'src/**', 'package.json', 'LICENSE'],
  asar: true,
  extraResources: [{ from: 'browser-extension/gemini-web', to: 'gemini-web-bridge' }],
  artifactName: 'Syzer-Router-Setup-${version}-${arch}.${ext}',
  win: { target: [{ target: 'nsis', arch: ['x64'] }], icon: 'electron/installer-icon.png' },
  nsis: { oneClick: false, perMachine: false, allowToChangeInstallationDirectory: true, createDesktopShortcut: true, createStartMenuShortcut: true, deleteAppDataOnUninstall: false, license: 'LICENSE' },
  publish: [{ provider: 'github', ...updateRepository }],
};
