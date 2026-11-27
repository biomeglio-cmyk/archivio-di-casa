// Android: the app's data never leaves the phone by itself ("i documenti restano sul telefono").
// android.allowBackup: false (app.json) stops the Google Drive backup; from Android 12 the
// device-to-device transfer (a new phone set up from the old one) follows the data extraction
// rules instead, so this plugin writes rules that exclude every domain from both. The encrypted
// .sottomano backup of the app is the way to move documents.
const { withAndroidManifest, withDangerousMod, AndroidConfig } = require('expo/config-plugins');
const fs = require('fs');
const path = require('path');

const RULES = 'no_data_extraction';
const DOMAINS = ['root', 'file', 'database', 'sharedpref', 'external'];

const xml = () => {
  const excludes = DOMAINS.map((domain) => `    <exclude domain="${domain}" path="." />`).join('\n');
  return `<?xml version="1.0" encoding="utf-8"?>
<!-- Nothing is backed up to the cloud or copied to a new phone (plugins/with-no-data-transfer.js) -->
<data-extraction-rules>
  <cloud-backup>
${excludes}
  </cloud-backup>
  <device-transfer>
${excludes}
  </device-transfer>
</data-extraction-rules>
`;
};

module.exports = function withNoDataTransfer(config) {
  config = withAndroidManifest(config, (mod) => {
    const application = AndroidConfig.Manifest.getMainApplicationOrThrow(mod.modResults);
    application.$['android:allowBackup'] = 'false';
    application.$['android:fullBackupContent'] = 'false';
    application.$['android:dataExtractionRules'] = `@xml/${RULES}`;
    return mod;
  });
  return withDangerousMod(config, [
    'android',
    async (mod) => {
      const folder = path.join(mod.modRequest.platformProjectRoot, 'app', 'src', 'main', 'res', 'xml');
      fs.mkdirSync(folder, { recursive: true });
      fs.writeFileSync(path.join(folder, `${RULES}.xml`), xml());
      return mod;
    },
  ]);
};
