/* Google Drive private-ledger config for the 記帳儲蓄 PWA.
 *
 * The Client ID, API key, and Cloud project number are not secrets, but a
 * client secret or refresh token must NEVER be placed here or committed.
 *
 * Fill these in from the same Google Cloud project before telling the user
 * the feature is ready. See README.md for the Cloud Console steps.
 */
window.LEDGER_DRIVE_CONFIG = {
  // OAuth 2.0 Web client ID (Authorized JavaScript origins:
  // https://marcoma309.github.io , http://localhost:4173 , http://127.0.0.1:4173)
  clientId: 'YOUR_GOOGLE_OAUTH_CLIENT_ID',
  // Cloud project number, required by Google Picker when using drive.file
  appId: 'YOUR_GOOGLE_CLOUD_PROJECT_NUMBER',
  // Browser API key for Google Picker (restrict by HTTP referrer, including
  // https://marcoma309.github.io/* and https://docs.google.com/*)
  apiKey: 'YOUR_GOOGLE_API_KEY',
  ledgerTitle: '記帳儲蓄-ledger.json',
  scope: 'https://www.googleapis.com/auth/drive.file'
};
