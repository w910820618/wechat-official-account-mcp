/**
 * 新增接口的请求形态回归检查
 *
 *   npm run build && node scripts/verify-new-actions.mjs
 *
 * 用真实的 WechatApiClient（只替换底层 httpClient）断言每个新增接口的
 * HTTP 方法、路径、查询参数与请求体都与微信官方文档一致，并覆盖：
 *   - errcode 为字符串 "0" 时不误报失败
 *   - clear_quota/v2 以 AppSecret 鉴权，不携带 access_token
 *   - get_district 以 status 非 0 表示失败
 *   - multipart 上传（OCR、语音、客服头像）
 * 以及工具层的参数映射与必填校验。
 */
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const { WechatApiClient } = await import(path.join(root, 'dist/src/wechat/api-client.js'));
const { ACTION_CATALOG } = await import(path.join(root, 'dist/src/mcp-tool/registry.js'));
const tools = await import(path.join(root, 'dist/src/mcp-tool/tools/index.js'));

/** 记录调用的客户端：返回 [client, calls] */
function recording(payload = {}) {
  const calls = [];
  const c = new WechatApiClient({
    getAccessToken: async () => ({ accessToken: 't' }),
    getAppId: () => 'wxAPP',
    getAppSecret: () => 'SECRET',
  });
  c.httpClient = {
    get: async (p, cfg) => { calls.push({ method: 'GET', path: p, cfg }); return { data: payload }; },
    post: async (p, body, cfg) => { calls.push({ method: 'POST', path: p, body, cfg }); return { data: payload }; },
  };
  return [c, calls];
}

const last = (calls) => calls[calls.length - 1];

// 1. 每个新增方法的请求形态（方法 / 路径 / 参数 / 请求体）
const cases = [
  ['getCallbackIp', [], 'GET', '/cgi-bin/getcallbackip'],
  ['checkCallback', ['all', 'DEFAULT'], 'POST', '/cgi-bin/callback/check', { body: { action: 'all', check_operator: 'DEFAULT' } }],
  ['getTicket', ['jsapi'], 'GET', '/cgi-bin/ticket/getticket', { params: { type: 'jsapi' } }],
  ['getDraftSwitchStatus', [], 'POST', '/cgi-bin/draft/switch', { params: { checkonly: 1 } }],
  ['openDraftSwitch', [], 'POST', '/cgi-bin/draft/switch'],
  ['getPublishedArticle', ['A1'], 'POST', '/cgi-bin/freepublish/getarticle', { body: { article_id: 'A1' } }],
  ['uploadNewsForMass', [[{ title: 't', thumb_media_id: 'm', content: 'c' }]], 'POST', '/cgi-bin/media/uploadnews',
    { body: { articles: [{ title: 't', thumb_media_id: 'm', content: 'c' }] } }],
  ['tryMatchMenu', ['o1'], 'POST', '/cgi-bin/menu/trymatch', { body: { user_id: 'o1' } }],
  ['getUserTagIds', ['o1'], 'POST', '/cgi-bin/tags/getidlist', { body: { openid: 'o1' } }],
  ['sendTyping', ['o1', 'Typing'], 'POST', '/cgi-bin/message/custom/typing', { body: { touser: 'o1', command: 'Typing' } }],
  ['getOnlineKfList', [], 'GET', '/cgi-bin/customservice/getonlinekflist'],
  ['inviteKfWorker', ['a@b', 'wx'], 'POST', '/customservice/kfaccount/inviteworker', { body: { kf_account: 'a@b', invite_wx: 'wx' } }],
  ['createKfSession', ['a@b', 'o1'], 'POST', '/customservice/kfsession/create', { body: { kf_account: 'a@b', openid: 'o1' } }],
  ['closeKfSession', ['a@b', 'o1'], 'POST', '/customservice/kfsession/close', { body: { kf_account: 'a@b', openid: 'o1' } }],
  ['getKfSession', ['o1'], 'GET', '/customservice/kfsession/getsession', { params: { openid: 'o1' } }],
  ['getKfSessionList', ['a@b'], 'GET', '/customservice/kfsession/getsessionlist', { params: { kf_account: 'a@b' } }],
  ['getKfWaitCase', [], 'GET', '/customservice/kfsession/getwaitcase'],
  ['getMassStatus', ['123'], 'POST', '/cgi-bin/message/mass/get', { body: { msg_id: '123' } }],
  ['getMassSpeed', [], 'POST', '/cgi-bin/message/mass/speed/get'],
  ['setMassSpeed', [3], 'POST', '/cgi-bin/message/mass/speed/set', { body: { speed: 3 } }],
  ['translateContent', ['你好', 'zh_CN', 'en_US'], 'POST', '/cgi-bin/media/voice/translatecontent',
    { body: '你好', params: { lfrom: 'zh_CN', lto: 'en_US' } }],
  ['queryVoiceRecognition', ['v1', 'zh_CN'], 'POST', '/cgi-bin/media/voice/queryrecoresultfortext', { params: { voice_id: 'v1', lang: 'zh_CN' } }],
  ['getMerchantCategory', [], 'GET', '/wxa/get_merchant_category'],
  ['applyMerchant', [{ nickname: 'n' }], 'POST', '/wxa/apply_merchant', { body: { nickname: 'n' } }],
  ['getMerchantAuditInfo', [7], 'GET', '/wxa/get_merchant_audit_info', { params: { audit_id: 7 } }],
  ['modifyMerchant', ['m', 'i'], 'POST', '/wxa/modify_merchant', { body: { headimg_mediaid: 'm', intro: 'i' } }],
  ['searchMapPoi', [1, 'k'], 'POST', '/wxa/search_map_poi', { body: { districtid: 1, keyword: 'k' } }],
  ['createMapPoi', [{ name: 'n' }], 'POST', '/wxa/create_map_poi', { body: { name: 'n' } }],
  ['addStore', [{ map_poi_id: 'p' }], 'POST', '/wxa/add_store', { body: { map_poi_id: 'p' } }],
  ['getStoreInfo', ['p'], 'POST', '/wxa/get_store_info', { body: { poi_id: 'p' } }],
  ['getStoreList', [0, 20], 'POST', '/wxa/get_store_list', { body: { offset: 0, limit: 20 } }],
  ['updateStore', [{ poi_id: 'p' }], 'POST', '/wxa/update_store', { body: { poi_id: 'p' } }],
  ['deleteStore', ['p'], 'POST', '/wxa/del_store', { body: { poi_id: 'p' } }],
  ['sendChannelMsg', [{ status: 1 }], 'POST', '/cityservice/sendchannelmsg', { body: { status: 1 } }],
];
for (const [method, args, httpMethod, p, expect = {}] of cases) {
  const [c, calls] = recording({ errcode: 0 });
  await c[method](...args);
  const call = last(calls);
  assert.equal(call.method, httpMethod, `${method} 应使用 ${httpMethod}`);
  assert.equal(call.path, p, `${method} 路径不对`);
  if (expect.body !== undefined) assert.deepEqual(call.body, expect.body, `${method} 请求体不对`);
  if (expect.params) assert.deepEqual(call.cfg.params, expect.params, `${method} 查询参数不对`);
}
console.log(`✓ ${cases.length} 个新增方法的请求方法/路径/参数/请求体`);

// 2. datacube 新增接口
const datacube = {
  getUpstreamMsgHour: 'getupstreammsghour', getUpstreamMsgWeek: 'getupstreammsgweek', getUpstreamMsgMonth: 'getupstreammsgmonth',
  getUpstreamMsgDist: 'getupstreammsgdist', getUpstreamMsgDistWeek: 'getupstreammsgdistweek',
  getUpstreamMsgDistMonth: 'getupstreammsgdistmonth', getUserReadHour: 'getuserreadhour', getUserShareHour: 'getusersharehour',
};
for (const [method, name] of Object.entries(datacube)) {
  const [c, calls] = recording({ list: [] });
  await c[method]('2025-01-01', '2025-01-01');
  assert.equal(last(calls).path, `/datacube/${name}`);
  assert.deepEqual(last(calls).body, { begin_date: '2025-01-01', end_date: '2025-01-01' });
}
console.log('✓ 8 个 datacube 新增接口');

// 3. errcode / status 边界
{
  const [c] = recording({ errcode: '0', errmsg: 'ok' });
  await c.addVoiceForRecognition('v', Buffer.from('x'), 'a.mp3');
  const [c2] = recording({ errcode: 48001, errmsg: 'api unauthorized' });
  await assert.rejects(() => c2.getUserTagIds('o'), /api unauthorized \(48001\)/);
  const [c3] = recording({ status: 110, message: '请求来源非法' });
  await assert.rejects(() => c3.getDistrict(), /\(110\)/, 'get_district 的 status 非 0 应视为失败');
  const [c4] = recording({ status: 0, message: 'query ok', result: [[], [], []] });
  assert.equal((await c4.getDistrict()).status, 0);
  console.log('✓ errcode "0" 视为成功 / errcode 抛出 / get_district status 处理');
}

// 4. clear_quota/v2：AppSecret 走查询参数，跳过 access_token
{
  const [c, calls] = recording({ errcode: 0 });
  await c.clearQuotaByAppSecret();
  const call = last(calls);
  assert.equal(call.path, '/cgi-bin/clear_quota/v2');
  assert.deepEqual(call.cfg.params, { appid: 'wxAPP', appsecret: 'SECRET' });
  assert.equal(call.cfg.skipAccessToken, true, 'clear_quota/v2 不得携带 access_token');

  // 拦截器确实跳过：用真实 axios 实例跑一次请求拦截器
  const real = new WechatApiClient({ getAccessToken: async () => { throw new Error('不应获取 token'); } });
  const handler = real.httpClient.interceptors.request.handlers[0].fulfilled;
  const cfg = await handler({ url: '/cgi-bin/clear_quota/v2', skipAccessToken: true });
  assert.equal(cfg.url, '/cgi-bin/clear_quota/v2', 'skipAccessToken 时 URL 不应追加 access_token');
  console.log('✓ clear_quota/v2 以 AppSecret 鉴权且不带 access_token');
}

// 5. multipart 上传：OCR 文件 / OCR URL / 客服头像
{
  const [c, calls] = recording({ errcode: 0 });
  await c.callVision('/cv/img/aicrop', { image: { data: Buffer.from('img'), fileName: 'a.jpg' } }, { ratios: '1,2.35' });
  let call = last(calls);
  assert.equal(call.path, '/cv/img/aicrop');
  assert.match(call.cfg.headers['content-type'], /multipart\/form-data/);
  const form = call.body.getBuffer().toString();
  assert.match(form, /name="img"; filename="a.jpg"/);
  assert.match(form, /name="ratios"[\s\S]*1,2\.35/);

  await c.callVision('/cv/ocr/idcard', { imgUrl: 'https://x/y.jpg' });
  call = last(calls);
  assert.deepEqual(call.cfg.params, { img_url: 'https://x/y.jpg' });

  await c.uploadKfHeadImg('a@b', Buffer.from('jpg'), 'h.jpg');
  call = last(calls);
  assert.equal(call.path, '/customservice/kfaccount/uploadheadimg');
  assert.deepEqual(call.cfg.params, { kf_account: 'a@b' });
  assert.match(call.body.getBuffer().toString(), /name="media"; filename="h.jpg"/);
  console.log('✓ multipart：OCR 文件与 URL 两种来源、客服头像');
}

// 6. 工具层映射与校验
{
  const [c, calls] = recording({ errcode: 0, msg_status: 'SEND_SUCCESS' });
  const out = JSON.parse((await tools.massSendMcpTool.handler({ action: 'get_status', msgId: 123 }, c)).content[0].text);
  assert.equal(out.msgStatus, 'SEND_SUCCESS');
  assert.deepEqual(last(calls).body, { msg_id: '123' });

  await tools.massSendMcpTool.handler({
    action: 'upload_news',
    newsArticles: [{ title: 'T', thumbMediaId: 'M', content: 'C', showCoverPic: 1 }],
  }, c);
  assert.deepEqual(last(calls).body.articles[0], {
    title: 'T', thumb_media_id: 'M', content: 'C', author: undefined, content_source_url: undefined,
    digest: undefined, show_cover_pic: 1, need_open_comment: undefined, only_fans_can_comment: undefined,
  });
  await assert.rejects(() => tools.massSendMcpTool.handler({ action: 'set_speed', speed: 9 }, c), /speed 取值 0-4/);

  await assert.rejects(() => tools.storeMcpTool.handler({ action: 'apply_merchant', nickname: 'n' }, c),
    /缺少参数：firstCatId, secondCatId, headimgMediaId, intro, qualificationList/);

  const [c2] = recording({ errcode: 0, name: '张三', valid_date: '', id: '1' });
  const ocr = JSON.parse((await tools.ocrMcpTool.handler({ action: 'idcard', imgUrl: 'https://x/y.jpg' }, c2)).content[0].text);
  assert.equal(ocr.result.name, '张三');
  assert.equal(ocr.result.validDate, '', 'OCR 结果键名应转为 camelCase');
  assert.ok(!('errcode' in ocr.result), 'OCR 结果不应包含 errcode');
  await assert.rejects(() => tools.ocrMcpTool.handler({ action: 'idcard' }, c2), /imgUrl、filePath 或 fileData/);

  await assert.rejects(() => tools.aiMcpTool.handler({ action: 'translate', content: 'a'.repeat(601), from: 'en_US', to: 'zh_CN' }, c2),
    /超过 600 字节/);

  const [c3, calls3] = recording({ errcode: 0 });
  await tools.medicalMcpTool.handler({
    action: 'send_msg', status: 1, openId: 'o', orderId: 'x', msgId: 'm', appId: 'wx', businessId: 2,
    businessInfo: { patHospitalId: 'h', patName: 'p', departmentName: 'd', appointmentTime: 't' },
  }, c3);
  assert.equal(last(calls3).body.business_info.pat_hospital_id, 'h');
  assert.equal(last(calls3).body.open_id, 'o');
  console.log('✓ 工具层：群发状态/图文/速度校验、门店必填、OCR camelCase、翻译长度、就医助手映射');
}

// 7. 目录：新增动作都已登记且模式正确
{
  const byId = Object.fromEntries(ACTION_CATALOG.map((s) => [s.id, s.mode]));
  const expectModes = {
    'wechat_draft.switch_open': 'd', 'wechat_mass_send.set_speed': 'd', 'wechat_account.clear_quota_by_secret': 'd',
    'wechat_kf_session.close': 'd', 'wechat_store.del_store': 'd', 'wechat_ocr.idcard': 'r', 'wechat_ai.translate': 'r',
    'wechat_medical.send_msg': 'w', 'wechat_publish.get_article': 'r', 'wechat_media_upload.get_hd_voice': 'r',
  };
  for (const [id, mode] of Object.entries(expectModes)) {
    assert.equal(byId[id], mode, `${id} 的模式应为 ${mode}`);
  }
  console.log(`✓ 动作目录共 ${ACTION_CATALOG.length} 个，新增动作模式正确`);
}

console.log('\n新增接口检查全部通过。');
