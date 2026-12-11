// The app's identity as electron-builder signs it. productName in packages/desktop/package.json
// and electron-builder.yml, and the artifact names derived from them, must agree; the tests fail
// when they drift apart.
export const PRODUCT_NAME = 'Workbench'
export const APP_ID = 'dev.workbench.desktop'
