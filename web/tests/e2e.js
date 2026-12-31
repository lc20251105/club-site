/* node tests/e2e.js [名稱片段…]　不給就全部跑。需先 python3 build.py（run_e2e.sh 會做） */
const L = require('./lib');
const tests = require('./flows');

(async () => {
  const only = process.argv.slice(2);
  const results = [];
  try {
    await L.setup();
    for (const [name, fn] of tests) {
      if (only.length && !only.some(o => name.includes(o))) continue;
      L.T.current = name;
      const before = L.T.problems.length, t0 = Date.now();
      try {
        const note = await fn();
        if (L.T.problems.length > before) throw new Error('console 錯誤：\n    ' + L.T.problems.slice(before).join('\n    '));
        results.push(true);
        console.log(`PASS ${name}${note ? '：' + note : ''} (${((Date.now() - t0) / 1000).toFixed(1)}s)`);
      } catch (e) {
        results.push(false);
        console.log(`FAIL ${name}：${e.message}`);
        if (process.env.STACK) console.log(e.stack);
        for (const [i, ctx] of L.T.browser.contexts().entries()) for (const p of ctx.pages()) await p.screenshot({ path: `/tmp/fail-${results.length}-${i}.png` }).catch(() => {});
        if (L.T.problems.length > before) console.log('    console：\n    ' + L.T.problems.slice(before).join('\n    '));
      }
      for (const ctx of L.T.browser.contexts()) await ctx.close().catch(() => {});
    }
  } catch (e) {
    results.push(false);
    console.log('FAIL 環境啟動：' + (e.stack || e.message));
  } finally { await L.teardown(); }
  const failed = results.filter(x => !x).length;
  console.log(`\n總計 ${results.length} 項：通過 ${results.length - failed}，失敗 ${failed}`);
  process.exit(failed ? 1 : 0);
})();
