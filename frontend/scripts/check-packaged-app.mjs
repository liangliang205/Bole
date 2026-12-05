import { chromium } from 'playwright';

const results = [];
const check = (name, ok, detail = '') => {
  results.push(ok);
  process.stdout.write(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}\n`);
};

const browser = await chromium.connectOverCDP('http://127.0.0.1:9222');
const pages = browser.contexts().flatMap((ctx) => ctx.pages());
const page = pages.find((item) => item.url().startsWith('http://127.0.0.1'));
if (!page) {
  process.stdout.write(`找不到页面，pages=${pages.map((p) => p.url()).join(', ')}\n`);
  process.exit(1);
}
process.stdout.write(`连接页面：${page.url()}\n`);
await page.waitForTimeout(1500);

// 新会话页的统一入口，避免上一次运行留下的来源影响下面的断言
await page.click('#new-run-btn').catch(() => undefined);
await page.waitForTimeout(300);

// 来源菜单只保留两个入口：从招聘邮箱收取、让伯乐处理招聘邮箱
await page.click('#new-mail-summary');
await page.waitForTimeout(250);
const menuItems = await page.evaluate(() =>
  [...document.querySelectorAll('#mail-source-menu button')].map((n) => n.textContent?.trim().slice(0, 12) ?? ''));
check('来源菜单只有两项', menuItems.length === 2, menuItems.join(' / '));
const chipDefault = await page.evaluate(() => document.getElementById('new-mail-source-state')?.textContent?.trim() ?? '');
check('默认标签为未启用', chipDefault === '未启用', chipDefault);
await page.click('#new-mail-summary');
await page.waitForTimeout(150);

// 不选来源 + 不带附件 → 应被拦下（必须上传简历或改用招聘邮箱）
await page.fill('#new-requirements', '打包验证：找一位全栈工程师');
await page.click('#new-start');
await page.waitForTimeout(900);
const noneHint = await page.evaluate(() => document.getElementById('new-hint')?.textContent?.trim() ?? '');
process.stdout.write(`未选来源拦截提示：${noneHint}\n`);
check('未选来源且不带附件时被拦下', noneHint.includes('请上传简历或选择从招聘邮箱收取'), noneHint);
const stillEmpty = await page.evaluate(() => document.getElementById('chat-view')?.classList.contains('hidden'));
check('未选来源时没有进入对话页', Boolean(stillEmpty));

// 「让伯乐处理招聘邮箱」= 对话提问，纯文本应能直接发送
await page.click('#new-mail-summary');
await page.click('#mail-source-settings');
await page.waitForTimeout(300);
const chipAsk = await page.evaluate(() => document.getElementById('new-mail-source-state')?.textContent?.trim() ?? '');
check('「让伯乐处理招聘邮箱」进入对话态', chipAsk === '对话', chipAsk);
await page.click('#new-start');
await page.waitForTimeout(1500);
const hint = await page.evaluate(() => document.getElementById('new-hint')?.textContent?.trim() ?? '');
process.stdout.write(`提示文本：${hint}\n`);
const enteredChat = await page.evaluate(() => !document.getElementById('chat-view')?.classList.contains('hidden'));
check('对话态下纯文本消息进入对话页', enteredChat);
check('对话态不再提示上传简历', !hint.includes('请上传简历'), hint);
check('没有再调用不存在的接口', !hint.includes('未知接口'), hint);
// 首条消息会真的调用模型：等到伯乐的回答出现
const answered = await page
  .waitForFunction(() => document.querySelectorAll('#chat-view .msg.assistant').length > 0, null, { timeout: 90000 })
  .then(() => true)
  .catch(() => false);
check('伯乐返回了文字回答', answered);

// 设置 / 知识库 / 帮助 可点
const toggle = async (label, selector, probe) => {
  const before = await probe();
  await page.click(selector, { timeout: 5000 }).catch(() => undefined);
  await page.waitForTimeout(700);
  const after = await probe();
  check(label, JSON.stringify(before) !== JSON.stringify(after), `${JSON.stringify(before)} → ${JSON.stringify(after)}`);
};
await toggle('打开设置', '#open-settings', () => page.evaluate(() => !document.getElementById('settings-modal')?.classList.contains('hidden')));
await page.keyboard.press('Escape');
await page.waitForTimeout(400);
await toggle('打开知识库', '#open-knowledge', () => page.evaluate(() => !document.getElementById('knowledge-modal')?.classList.contains('hidden')));
await page.keyboard.press('Escape').catch(() => undefined);
await page.waitForTimeout(300);
await toggle('打开帮助', '#help-open', () => page.evaluate(() => document.getElementById('help-dialog')?.open === true));

await browser.close();
const failed = results.filter((ok) => !ok).length;
process.stdout.write(`\n${results.length - failed}/${results.length} 通过\n`);
process.exit(failed === 0 ? 0 : 1);
