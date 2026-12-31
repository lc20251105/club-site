/* node harness/dev.js：起本機環境＋測試資料，給人手動試用。Ctrl+C 結束。 */
const { execFileSync } = require('child_process');
const path = require('path');
const { start } = require('./stack');
const { seed, PEOPLE, PASSWORD } = require('./seed');
(async () => {
  execFileSync('python3', [path.join(__dirname, '../build.py')], { stdio: 'inherit' });
  const env = await start();
  await seed(env);
  console.log(`\n顧客站 ${env.url}/lc/　${env.url}/mami/\n後台   ${env.url}/lc/admin/\n密碼一律 ${PASSWORD}`);
  for (const [k, [phone, nick]] of Object.entries(PEOPLE)) console.log(`  ${k.padEnd(10)} ${phone}  ${nick}`);
  for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, async () => { await env.stop(); process.exit(0); });
})().catch(e => { console.error(e); process.exit(1); });
