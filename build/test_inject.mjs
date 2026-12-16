/**
 * 直接验证 _invite.js 的注入是否真的把配置写进请柬页 HTML。
 * mock env.ASSETS（返回本地 refer index.html）与 env.DB（返回一份请柬配置），
 * 然后逐项断言：新人名 / 3D图案 / 古风诗句 / 页脚文案 / 字体样式。
 *
 * 用法：node build/test_inject.mjs
 */
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { renderInvite } from '../functions/_invite.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const srcHtml = fs.readFileSync(path.join(ROOT, 'public', 'invite', 'index.html'), 'utf8');

const CFG = {
  couple: { a: '张三测试', b: '李四测试' },
  dateISO: '2026-10-01T12:00',
  venue: '测试场地',
  heroShape: { type: 'knot', opacity: 0.8, scale: 1.2, y: 0 },
  style: { albumGufeng: 'on', font: 'kai', scale: 1.1, titleScale: 1.2, albumText: 'off' },
  gufeng: {
    main: '梦里挑灯看剑', sub: '梦回吹角连营', seal: '龙凤双印',
    font: 'zhuan', sealStyle: 'zhuibai', sealWorn: 2, size: 19, stagger: 3,
  },
  i18nOverride: { zh: { 'footer.made': '页脚测试文字ABC' } },
};

const env = {
  ASSETS: {
    fetch: async () => new Response(srcHtml, { status: 200, headers: { 'content-type': 'text/html' } }),
  },
  DB: {
    prepare: () => ({ first: async () => ({ value: JSON.stringify(CFG) }) }),
  },
};

const ctx = {
  request: new Request('https://example.com/invite/'),
  env,
  params: { path: [] },
};

const res = await renderInvite(ctx, '/invite/index.html');
const out = await res.text();

let fail = 0;
function check(name, cond) {
  if (!cond) fail++;
  console.log((cond ? '  [OK]   ' : '  [FAIL] ') + name);
}

console.log('\n请柬页注入校验（HTTP ' + res.status + '，' + out.length + ' 字节）：');
check('页面渲染成功（非空）', out.length > 1000);
check('注入了 __WEDDING_CONFIG__', out.includes('window.__WEDDING_CONFIG__={'));
check('新人名生效（张三测试）', out.includes('张三测试'));
check('场地生效（测试场地）', out.includes('测试场地'));
check('3D 图案生效（knot）', out.includes('"type":"knot"'));
check('古风主句注入（梦里挑灯看剑）', out.includes('梦里挑灯看剑'));
check('古风印章注入（龙凤双印）', out.includes('龙凤双印'));
check('古风样式注入（wb-inv-gufeng）', out.includes('wb-inv-gufeng'));
check('字体样式注入（wb-inv-style）', out.includes('wb-inv-style'));
check('页脚文案覆盖（页脚测试文字ABC）', out.includes('页脚测试文字ABC'));
check('印章放宽到 4 字（slice(0, 4)）', out.includes('.slice(0, 4)'));

console.log('\n结果：' + (fail === 0 ? '全部通过' : fail + ' 项未通过'));
process.exit(fail === 0 ? 0 : 1);
