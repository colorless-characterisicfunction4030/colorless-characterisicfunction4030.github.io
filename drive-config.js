/* Google Drive private-ledger config for the 記帳儲蓄 PWA.
 *
 * The Client ID, API key, and Cloud project number are not secrets, but a
 * client secret or refresh token must NEVER be placed here or committed.
 *
 * See README.md for the Cloud Console origins and scopes.
 */
window.LEDGER_DRIVE_CONFIG = {
  // OAuth 2.0 Web client ID (Authorized JavaScript origins:
  // https://marcoma309.github.io , http://localhost:4173 , http://127.0.0.1:4173)
  clientId: '599415967923-jcll3ouuk160vv4e1idpflasg1sqf6nn.apps.googleusercontent.com',
  // Cloud project number, required by Google Picker when using drive.file
  appId: '599415967923',
  // Browser API key for Google Picker (restrict by HTTP referrer, including
  // https://marcoma309.github.io/* and https://docs.google.com/*)
  apiKey: 'AIzaSyBMvUG_zc8jQFjJc5Es_M8Huzx38zKRTO4',
  ledgerTitle: '記帳儲蓄-ledger.json',
  scope: 'https://www.googleapis.com/auth/drive.file'
};
