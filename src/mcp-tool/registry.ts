import { McpTool, WechatApiClient, WechatToolResult } from './types.js';
import { mcpTools } from './tools/index.js';

/**
 * 动作模式
 *  r = 只读，不修改远端任何数据
 *  w = 写入，但只做新增（可重复调用不产生破坏）
 *  d = 破坏性，会删除或覆盖已有远端内容
 */
export type ActionMode = 'r' | 'w' | 'd';

export interface ActionSpec {
  /** 全局唯一动作 ID，形如 `wechat_draft.add` */
  id: string;
  /** 所属工具（对应 mcpTools 中的 name） */
  tool: string;
  /** 工具内的 action 值；单操作工具为 null */
  action: string | null;
  mode: ActionMode;
  /** 供 search_actions 检索的一句话说明 */
  summary: string;
}

/**
 * 动作目录
 *
 * 这是读写分离的事实来源：每个 action 的模式在此声明一次，
 * 拆分后的工具注解、search_actions 检索、execute_*_action 的权限校验都由此派生。
 * 数据对照微信官方服务端 API 文档，新增 action 必须在此登记（`npm test` 会校验覆盖完整性）。
 */
const SPECS: Array<[string, string | null, ActionMode, string]> = [
  // ── 认证与账号 ──────────────────────────────────────────────
  ['wechat_auth', 'configure', 'w', '配置公众号 appId 与 appSecret'],
  ['wechat_auth', 'get_token', 'r', '获取当前 Access Token（自动刷新）'],
  ['wechat_auth', 'refresh_token', 'w', '重新获取 Access Token（稳定版模式在有效期内会返回同一 token，不强制失效）'],
  ['wechat_auth', 'get_config', 'r', '查看当前认证配置'],
  ['wechat_account', 'get_quota', 'r', '查询指定接口的每日调用额度与剩余次数'],
  ['wechat_account', 'get_rid_info', 'r', '用接口报错返回的 rid 查询请求/响应详情，定位故障'],
  ['wechat_account', 'get_api_domain_ip', 'r', '获取微信 API 服务器 IP 列表'],
  ['wechat_account', 'clear_quota', 'd', '重置全部接口的每日调用次数（每账号每月仅 10 次清零机会）'],
  ['wechat_account', 'clear_api_quota', 'd', '重置指定接口的每日调用次数'],
  ['wechat_account', 'change_openid', 'r', '账号迁移后把旧账号（原始ID gh_ 开头）的 openid 转换为新账号的 openid'],
  ['wechat_account', 'get_callback_ip', 'r', '获取微信推送服务器 IP 列表（用于放行回调来源）'],
  ['wechat_account', 'check_callback', 'r', '网络通信检测：检测微信服务器到回调地址的 DNS 解析与 ping 连通性'],
  ['wechat_account', 'clear_quota_by_secret', 'd', '用 AppSecret 重置全部接口的每日调用次数（access_token 失效时也可用，与 clear_quota 共用每月 10 次机会）'],
  ['wechat_account', 'get_ticket', 'r', '获取 JS-SDK（jsapi）或卡券（wx_card）临时票据 api_ticket'],

  // ── 草稿 ──────────────────────────────────────────────────
  ['wechat_draft', 'add', 'w', '新建草稿，支持图文消息(news)与图片消息(newspic)'],
  ['wechat_draft', 'get', 'r', '获取草稿详情'],
  ['wechat_draft', 'list', 'r', '获取草稿列表（分页）'],
  ['wechat_draft', 'count', 'r', '获取草稿总数'],
  ['wechat_draft', 'update', 'd', '按索引更新草稿中的指定文章（整篇覆盖，未提供的字段会被清空；改前先用 get 取回全文）'],
  ['wechat_draft', 'delete', 'd', '删除草稿'],
  ['wechat_draft', 'switch_status', 'r', '查询草稿箱开关状态（官方已废弃，仅兼容存量账号）'],
  ['wechat_draft', 'switch_open', 'd', '开启草稿箱，开启后不可关闭（官方已废弃，仅兼容存量账号）'],

  // ── 发布 ──────────────────────────────────────────────────
  ['wechat_publish', 'submit', 'w', '将草稿提交发布（异步，需轮询状态）'],
  ['wechat_publish', 'get', 'r', '查询发布任务状态与详情'],
  ['wechat_publish', 'list', 'r', '获取已成功发布的消息列表'],
  ['wechat_publish', 'delete', 'd', '按 article_id + index（从 1 开始）删除已发布文章，操作不可逆'],
  ['wechat_publish', 'get_article', 'r', '按 article_id 获取已发布图文的完整内容'],

  // ── 素材 ──────────────────────────────────────────────────
  ['wechat_permanent_media', 'add', 'w', '新增永久素材（图片/语音/视频/图文）'],
  ['wechat_permanent_media', 'get', 'r', '获取永久素材详情'],
  ['wechat_permanent_media', 'list', 'r', '分类型获取永久素材列表'],
  ['wechat_permanent_media', 'count', 'r', '获取永久素材总数，用于判断配额占用'],
  ['wechat_permanent_media', 'update', 'd', '按索引更新永久图文素材中的指定文章（旧版接口，官方将下线；新流程用 wechat_draft.update）'],
  ['wechat_permanent_media', 'delete', 'd', '删除永久素材'],
  ['wechat_media_upload', 'upload', 'w', '上传临时素材（图片/语音/视频/缩略图），3 天后失效'],
  ['wechat_media_upload', 'get', 'r', '下载临时素材（图片/语音以 base64 返回，视频返回下载地址）'],
  ['wechat_media_upload', 'list', 'r', '临时素材列表（微信无此接口，返回不支持说明）'],
  ['wechat_media_upload', 'get_hd_voice', 'r', '下载 JSSDK uploadVoice 上传的高清语音素材（speex，16K）'],
  ['wechat_upload_img', null, 'w', '上传图文消息内所需图片，不占用素材库配额'],

  // ── 用户与标签 ────────────────────────────────────────────
  ['wechat_user', 'get_user_list', 'r', '获取关注者 OpenID 列表（分页）'],
  ['wechat_user', 'get_user_info', 'r', '获取单个用户的基本信息'],
  ['wechat_user', 'batch_get_user_info', 'r', '批量获取用户基本信息（最多 100 个）'],
  ['wechat_user', 'get_user_summary', 'r', '获取用户增减数据（关注/取关）'],
  ['wechat_user', 'get_user_cumulate', 'r', '获取累计用户数据'],
  ['wechat_user', 'set_remark', 'd', '设置用户备注名（覆盖原有备注）'],
  ['wechat_tag', 'create', 'w', '创建用户标签'],
  ['wechat_tag', 'get_list', 'r', '获取全部标签列表'],
  ['wechat_tag', 'get_tag_users', 'r', '获取标签下的粉丝列表'],
  ['wechat_tag', 'update', 'd', '修改标签名称'],
  ['wechat_tag', 'delete', 'd', '删除标签'],
  ['wechat_tag', 'batch_tagging', 'w', '批量为用户打标签'],
  ['wechat_tag', 'batch_untagging', 'd', '批量为用户取消标签'],
  ['wechat_tag', 'get_user_tags', 'r', '获取单个用户身上的标签 ID 列表'],
  ['wechat_blacklist', 'get_list', 'r', '获取黑名单列表'],
  ['wechat_blacklist', 'block', 'w', '拉黑用户，被拉黑者收不到公众号消息'],
  ['wechat_blacklist', 'unblock', 'd', '取消拉黑用户'],

  // ── 菜单与消息 ────────────────────────────────────────────
  ['wechat_menu', 'create', 'w', '创建自定义菜单'],
  ['wechat_menu', 'get', 'r', '获取自定义菜单配置'],
  ['wechat_menu', 'get_selfmenu_info', 'r', '查询当前生效的菜单信息'],
  ['wechat_menu', 'delete', 'd', '删除自定义菜单'],
  ['wechat_menu', 'add_conditional', 'w', '创建个性化菜单（按用户群体展示不同菜单）'],
  ['wechat_menu', 'delete_conditional', 'd', '删除个性化菜单'],
  ['wechat_menu', 'try_match', 'r', '测试个性化菜单匹配结果（查看指定粉丝会看到的菜单）'],
  ['wechat_template_msg', 'send', 'w', '发送模板消息给指定用户'],
  ['wechat_template_msg', 'get_all_templates', 'r', '获取账号下已选用的模板列表'],
  ['wechat_template_msg', 'get_industry', 'r', '获取账号所属行业信息'],
  ['wechat_template_msg', 'add_template', 'w', '从模板库选用模板并获得模板 ID'],
  ['wechat_template_msg', 'set_industry', 'd', '设置账号所属行业，会删除原行业下已添加的模板'],
  ['wechat_template_msg', 'delete', 'd', '删除账号下的指定模板'],
  ['wechat_customer_service', 'get_records', 'r', '获取客服聊天记录'],
  ['wechat_customer_service', 'send_text', 'w', '发送客服文本消息'],
  ['wechat_customer_service', 'send_image', 'w', '发送客服图片消息'],
  ['wechat_customer_service', 'send_voice', 'w', '发送客服语音消息'],
  ['wechat_customer_service', 'send_video', 'w', '发送客服视频消息'],
  ['wechat_customer_service', 'send_music', 'w', '发送客服音乐消息'],
  ['wechat_customer_service', 'send_news', 'w', '发送客服图文消息'],
  ['wechat_customer_service', 'send_mpnews', 'w', '发送客服图文素材消息'],
  ['wechat_customer_service', 'typing', 'w', '向用户下发或取消“正在输入”状态'],
  ['wechat_subscribe_msg', 'send', 'w', '发送一次性订阅通知给授权用户'],
  ['wechat_mass_send', 'send_by_tag', 'w', '按标签群发消息'],
  ['wechat_mass_send', 'send_by_openid', 'w', '按 OpenID 列表群发消息（仅认证服务号，2~10000 人）'],
  ['wechat_mass_send', 'preview', 'w', '预览群发消息（会真实发送给指定用户查看样式）'],
  ['wechat_mass_send', 'delete', 'd', '删除群发消息'],
  ['wechat_mass_send', 'get_status', 'r', '查询群发消息发送状态'],
  ['wechat_mass_send', 'get_speed', 'r', '获取群发速度'],
  ['wechat_mass_send', 'set_speed', 'd', '设置群发速度（覆盖原设置，0=80w/分钟 … 4=10w/分钟）'],
  ['wechat_mass_send', 'upload_news', 'w', '上传群发用的图文消息素材（官方已建议改用草稿箱）'],
  ['wechat_auto_reply', 'get_current_info', 'r', '查询当前自动回复规则（关注回复、消息回复、关键词回复）'],
  ['wechat_kf_account', 'get_list', 'r', '获取客服账号列表'],
  ['wechat_kf_account', 'add', 'w', '添加客服账号'],
  ['wechat_kf_account', 'update', 'd', '修改客服账号信息'],
  ['wechat_kf_account', 'delete', 'd', '删除客服账号'],
  ['wechat_kf_account', 'get_online_list', 'r', '获取在线客服列表（含接待中会话数）'],
  ['wechat_kf_account', 'invite_worker', 'w', '邀请个人微信号绑定客服账号'],
  ['wechat_kf_account', 'upload_head_img', 'd', '设置客服头像（覆盖原头像）'],
  ['wechat_kf_session', 'create', 'w', '为用户创建会话，接入指定客服'],
  ['wechat_kf_session', 'close', 'd', '关闭客服与用户之间的会话'],
  ['wechat_kf_session', 'get_session', 'r', '查询用户当前的客服会话状态'],
  ['wechat_kf_session', 'get_session_list', 'r', '查询指定客服当前的会话列表'],
  ['wechat_kf_session', 'get_wait_case', 'r', '查询未接入的客服会话队列'],

  // ── 互动 ──────────────────────────────────────────────────
  ['wechat_comment', 'list', 'r', '查看指定文章的评论数据'],
  ['wechat_comment', 'open', 'w', '打开已群发文章的评论功能'],
  ['wechat_comment', 'close', 'd', '关闭已群发文章的评论功能'],
  ['wechat_comment', 'mark_elect', 'w', '把评论标记为精选'],
  ['wechat_comment', 'unmark_elect', 'd', '取消评论的精选标记'],
  ['wechat_comment', 'reply', 'w', '回复评论'],
  ['wechat_comment', 'delete', 'd', '删除评论'],
  ['wechat_comment', 'delete_reply', 'd', '删除评论的回复'],
  ['wechat_product_card', null, 'r', '获取视频号小店商品卡片的 DOM 结构与 product_key'],

  // ── 工具类 ────────────────────────────────────────────────
  ['wechat_qrcode', 'create_temp', 'w', '创建临时二维码（可设有效期，最长 30 天）'],
  ['wechat_qrcode', 'create_permanent', 'w', '创建永久二维码'],
  ['wechat_qrcode', 'get_url', 'r', '通过 ticket 换取二维码图片 URL'],
  ['wechat_short_url', 'generate', 'w', '长信息转短 key（不超过 4KB，需用 fetch 还原）'],
  ['wechat_short_url', 'fetch', 'r', '短 key 还原为长信息'],

  // ── 数据统计（全部只读） ──────────────────────────────────
  ['wechat_statistics', 'get_article_read', 'r', '获取发表内容每日阅读数据（含来源场景）'],
  ['wechat_statistics', 'get_article_share', 'r', '获取发表内容每日分享数据'],
  ['wechat_statistics', 'get_biz_summary', 'r', '获取发表内容概况总数据（跨度最多 30 天）'],
  ['wechat_statistics', 'get_article_total_detail', 'r', '获取发表内容详细数据（完读率、阅读时长、跳出位置）'],
  ['wechat_statistics', 'get_article_summary', 'r', '【旧接口·已停止维护】图文群发每日数据'],
  ['wechat_statistics', 'get_article_total', 'r', '【旧接口·已停止维护】图文群发总数据'],
  ['wechat_statistics', 'get_user_read', 'r', '【旧接口·已停止维护】图文阅读概况数据'],
  ['wechat_statistics', 'get_user_share', 'r', '【旧接口·已停止维护】图文分享转发数据'],
  ['wechat_statistics', 'get_upstream_message', 'r', '消息发送概况数据'],
  ['wechat_statistics', 'get_interface_summary', 'r', '接口调用分析数据'],
  ['wechat_statistics', 'get_interface_summary_hour', 'r', '接口调用分时数据'],
  ['wechat_statistics', 'get_upstream_message_hour', 'r', '消息发送分时数据（跨度 1 天）'],
  ['wechat_statistics', 'get_upstream_message_week', 'r', '消息发送周数据'],
  ['wechat_statistics', 'get_upstream_message_month', 'r', '消息发送月数据'],
  ['wechat_statistics', 'get_upstream_message_dist', 'r', '消息发送分布数据（跨度最多 15 天）'],
  ['wechat_statistics', 'get_upstream_message_dist_week', 'r', '消息发送分布周数据'],
  ['wechat_statistics', 'get_upstream_message_dist_month', 'r', '消息发送分布月数据'],
  ['wechat_statistics', 'get_user_read_hour', 'r', '图文阅读分时数据（跨度 1 天）'],
  ['wechat_statistics', 'get_user_share_hour', 'r', '图文转发分时数据（跨度 1 天）'],

  // ── 智能接口 ──────────────────────────────────────────────
  ['wechat_ai', 'translate', 'r', '微信翻译：中英互译（单次不超过 600 字节）'],
  ['wechat_ai', 'voice_upload', 'w', '上传 mp3 语音文件做语音识别（16k 单声道，最大 1M）'],
  ['wechat_ai', 'voice_result', 'r', '获取语音识别结果（与 voice_upload 使用同一 voiceId）'],
  ['wechat_ocr', 'idcard', 'r', 'OCR 身份证识别（正反面）'],
  ['wechat_ocr', 'bankcard', 'r', 'OCR 银行卡识别'],
  ['wechat_ocr', 'driving', 'r', 'OCR 行驶证识别'],
  ['wechat_ocr', 'driving_license', 'r', 'OCR 驾驶证识别'],
  ['wechat_ocr', 'biz_license', 'r', 'OCR 营业执照识别'],
  ['wechat_ocr', 'comm', 'r', 'OCR 通用印刷体识别'],
  ['wechat_ocr', 'menu', 'r', 'OCR 菜单识别（菜品名与价格）'],
  ['wechat_ocr', 'ai_crop', 'r', '图片智能裁剪（按宽高比给出主体裁剪框）'],
  ['wechat_ocr', 'qrcode', 'r', '识别图片中的二维码、条码、DataMatrix、PDF417'],

  // ── 微信门店（门店小程序） ────────────────────────────────
  ['wechat_store', 'get_merchant_category', 'r', '拉取门店小程序的一级/二级类目'],
  ['wechat_store', 'apply_merchant', 'w', '创建门店小程序（提交审核）'],
  ['wechat_store', 'get_merchant_audit_info', 'r', '查询门店小程序审核结果'],
  ['wechat_store', 'modify_merchant', 'd', '修改门店小程序头像与简介（覆盖原信息）'],
  ['wechat_store', 'get_district', 'r', '获取省市区三级地区信息（含地区 ID）'],
  ['wechat_store', 'search_map_poi', 'r', '按地区与关键词搜索腾讯地图门店信息'],
  ['wechat_store', 'create_map_poi', 'w', '在腾讯地图中创建门店'],
  ['wechat_store', 'add_store', 'w', '新增门店（提交审核）'],
  ['wechat_store', 'get_store_info', 'r', '获取门店详情'],
  ['wechat_store', 'get_store_list', 'r', '获取门店列表（分页）'],
  ['wechat_store', 'update_store', 'd', '更新门店图片、电话、营业时间等信息（覆盖原信息）'],
  ['wechat_store', 'del_store', 'd', '删除门店'],

  // ── 微信就医助手 ──────────────────────────────────────────
  ['wechat_medical', 'send_msg', 'w', '下发就医助手消息（挂号、候诊、缴费等，需申请开通）'],
];

/** 动作目录（由 SPECS 展开） */
export const ACTION_CATALOG: ActionSpec[] = SPECS.map(([tool, action, mode, summary]) => ({
  id: action ? `${tool}.${action}` : tool,
  tool,
  action,
  mode,
  summary,
}));

const BY_ID = new Map(ACTION_CATALOG.map((s) => [s.id, s]));
const BY_TOOL = new Map<string, McpTool>(mcpTools.map((t) => [t.name, t]));

export function getActionSpec(id: string): ActionSpec | undefined {
  return BY_ID.get(id);
}

export function actionsOfTool(tool: string): ActionSpec[] {
  return ACTION_CATALOG.filter((s) => s.tool === tool);
}

/**
 * 按关键词检索动作。
 * 匹配范围：动作 ID、所属工具名、说明文本。中英文均可（大小写不敏感）。
 */
export function searchActions(query: string, opts: { mode?: ActionMode; limit?: number } = {}): ActionSpec[] {
  const limit = opts.limit ?? 20;
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean);

  return ACTION_CATALOG
    .filter((s) => !opts.mode || s.mode === opts.mode)
    .map((s) => {
      const haystack = `${s.id} ${s.tool} ${s.summary}`.toLowerCase();
      // 全部关键词命中才算匹配（AND 语义），避免长尾噪声
      const hits = terms.filter((t) => haystack.includes(t)).length;
      return { s, hits, exact: s.id.toLowerCase() === query.toLowerCase() ? 1 : 0 };
    })
    .filter((x) => x.hits === terms.length || x.exact)
    .sort((a, b) => b.exact - a.exact || b.hits - a.hits)
    .slice(0, limit)
    .map((x) => x.s);
}

/**
 * 执行一个目录中的动作。
 *
 * 复用各工具既有的 handler：把 `{ action, ...params }` 交给所属工具，
 * 因此 108 个 action 的实现无需重写。
 *
 * @param expected 调用侧声明的预期模式，用于权限校验；
 *                 传入后若与目录登记不符直接拒绝，防止只读工具被借道执行写操作。
 */
export async function dispatchAction(
  id: string,
  params: Record<string, unknown>,
  apiClient: WechatApiClient,
  expected?: 'read' | 'write'
): Promise<WechatToolResult> {
  const spec = BY_ID.get(id);
  if (!spec) {
    throw new Error(`未知动作: ${id}`);
  }

  if (expected === 'read' && spec.mode !== 'r') {
    throw new Error(`动作 ${id} 不是只读操作（模式 ${spec.mode}），不能通过只读入口执行`);
  }
  if (expected === 'write' && spec.mode === 'r') {
    throw new Error(`动作 ${id} 是只读操作，应通过只读入口执行`);
  }

  const tool = BY_TOOL.get(spec.tool);
  if (!tool) {
    throw new Error(`动作 ${id} 所属工具 ${spec.tool} 未注册`);
  }

  const args = spec.action === null ? params : { ...params, action: spec.action };
  return tool.handler(args, apiClient);
}
