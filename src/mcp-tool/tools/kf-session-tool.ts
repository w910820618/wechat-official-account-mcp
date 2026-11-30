import { z } from 'zod';
import { McpTool, WechatApiClient, WechatToolResult } from '../types.js';
import { jsonResult } from '../json-result.js';

const KF_SESSION_ACTIONS = ['create', 'close', 'get_session', 'get_session_list', 'get_wait_case'] as const;

const kfAccountSchema = z.string()
  .regex(/^[A-Za-z0-9_]{1,10}@[A-Za-z0-9_-]{1,30}$/, '格式：账号前缀@公众号微信号');

const kfSessionToolSchema = z.object({
  action: z.enum(KF_SESSION_ACTIONS),
  kfAccount: kfAccountSchema.optional(),
  openId: z.string().min(1, 'OpenID不能为空').optional(),
});

const toIso = (ts?: number) => (ts ? new Date(ts * 1000).toISOString() : null);

/**
 * 客服会话控制
 *
 * 会话由用户发起后进入「未接入」队列，可由客服接入（create）或关闭（close）。
 * 仅认证账号可用。
 */
export const kfSessionMcpTool: McpTool = {
  name: 'wechat_kf_session',
  description:
    '微信公众号客服会话控制 - 创建/关闭客服与用户之间的会话，查询用户当前会话状态、客服会话列表、未接入会话队列。仅认证账号可用。',
  inputSchema: {
    action: z.enum(KF_SESSION_ACTIONS).describe(
      '操作类型：create(为用户接入指定客服), close(关闭会话), get_session(查询用户当前会话状态), ' +
      'get_session_list(查询客服的会话列表), get_wait_case(查询未接入会话列表)'
    ),
    kfAccount: kfAccountSchema.optional()
      .describe('客服账号（格式：账号前缀@公众号微信号；create、close、get_session_list 时必需）'),
    openId: z.string().optional().describe('用户 OpenID（create、close、get_session 时必需）'),
  },
  handler: async (params: unknown, apiClient: WechatApiClient): Promise<WechatToolResult> => {
    const args = kfSessionToolSchema.parse(params);

    switch (args.action) {
      case 'create':
      case 'close': {
        if (!args.kfAccount || !args.openId) {
          throw new Error(`${args.action} 操作需要 kfAccount 和 openId 参数`);
        }
        if (args.action === 'create') {
          await apiClient.createKfSession(args.kfAccount, args.openId);
        } else {
          await apiClient.closeKfSession(args.kfAccount, args.openId);
        }
        return jsonResult({
          action: args.action,
          kfAccount: args.kfAccount,
          openId: args.openId,
        });
      }

      case 'get_session': {
        if (!args.openId) {
          throw new Error('get_session 操作需要 openId 参数');
        }
        const result = await apiClient.getKfSession(args.openId);
        return jsonResult({
          action: 'get_session',
          openId: args.openId,
          // kf_account 为空表示用户当前未被任何客服接入
          kfAccount: result.kf_account || null,
          createTime: toIso(result.createtime),
        });
      }

      case 'get_session_list': {
        if (!args.kfAccount) {
          throw new Error('get_session_list 操作需要 kfAccount 参数');
        }
        const result = await apiClient.getKfSessionList(args.kfAccount);
        const sessions = result.sessionlist ?? [];
        return jsonResult({
          action: 'get_session_list',
          kfAccount: args.kfAccount,
          count: sessions.length,
          sessions: sessions.map(item => ({
            openId: item.openid,
            createTime: toIso(item.createtime),
          })),
        });
      }

      case 'get_wait_case': {
        const result = await apiClient.getKfWaitCase();
        const cases = result.waitcaselist ?? [];
        return jsonResult({
          action: 'get_wait_case',
          count: cases.length,
          total: result.count ?? cases.length,
          truncated: typeof result.count === 'number' ? result.count > cases.length : false,
          cases: cases.map(item => ({
            openId: item.openid,
            latestTime: toIso(item.latest_time),
          })),
        });
      }

      default:
        throw new Error(`不支持的操作: ${args.action}`);
    }
  },
};
