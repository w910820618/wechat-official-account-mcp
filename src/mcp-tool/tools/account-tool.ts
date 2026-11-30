import { z } from 'zod';
import { McpTool } from '../types.js';
import { WechatApiClient } from '../../wechat/api-client.js';
import { jsonResult } from '../json-result.js';

const accountToolSchema = z.object({
  action: z.enum([
    'clear_quota',
    'get_quota',
    'clear_api_quota',
    'get_rid_info',
    'get_api_domain_ip',
    'change_openid',
    'get_callback_ip',
    'check_callback',
    'clear_quota_by_secret',
    'get_ticket',
  ]),
  cgiPath: z.string().optional().describe('API 路径（如 /cgi-bin/message/custom/send）'),
  rid: z.string().optional().describe('接口报错返回的 rid'),
  fromAppId: z.string().optional().describe('原账号的原始ID（gh_ 开头，不是 AppID）'),
  openIdList: z.array(z.string()).max(100, '一次最多转换 100 个 openid').optional()
    .describe('需要转换的 openid 列表（一次最多 100 个，且必须是旧账号当前关注的用户）'),
  checkAction: z.enum(['dns', 'ping', 'all']).optional(),
  checkOperator: z.enum(['CHINANET', 'UNICOM', 'CAP', 'DEFAULT']).optional(),
  ticketType: z.enum(['jsapi', 'wx_card']).optional(),
});

export const accountMcpTool: McpTool = {
  name: 'wechat_account',
  description:
    '微信公众号账号与接口管理工具。查询/重置 API 调用配额、用 rid 定位接口报错、获取微信 API/推送服务器 IP、' +
    '检测回调网络、获取 JS-SDK 票据、转换 openid。' +
    '用于监控调用频率与排查接口故障。',
  inputSchema: {
    action: z.enum([
      'clear_quota',
      'get_quota',
      'clear_api_quota',
      'get_rid_info',
      'get_api_domain_ip',
      'change_openid',
      'get_callback_ip',
      'check_callback',
      'clear_quota_by_secret',
      'get_ticket',
    ]).describe(
      '操作类型：clear_quota(重置全部接口调用次数), get_quota(查询指定接口配额), ' +
      'clear_api_quota(重置指定接口调用次数), get_rid_info(用rid查询报错详情), ' +
      'get_api_domain_ip(获取微信API服务器IP), change_openid(转换openid), ' +
      'get_callback_ip(获取微信推送服务器IP), check_callback(检测微信到回调地址的网络连通性), ' +
      'clear_quota_by_secret(用AppSecret重置全部接口调用次数), get_ticket(获取JS-SDK/卡券临时票据)'
    ),
    cgiPath: z.string().optional().describe('API 路径（get_quota、clear_api_quota 时必需）'),
    rid: z.string().optional().describe('接口报错返回的 rid（get_rid_info 时必需）'),
    fromAppId: z.string().optional().describe('原账号的原始ID（gh_ 开头，不是 AppID；change_openid 时必需）'),
    openIdList: z.array(z.string()).optional()
      .describe('需要转换的 openid 列表（change_openid 时必需，一次最多 100 个）'),
    checkAction: z.enum(['dns', 'ping', 'all']).optional()
      .describe('检测动作（check_callback 时使用，默认 all）：dns(域名解析), ping(连通性), all(全部)'),
    checkOperator: z.enum(['CHINANET', 'UNICOM', 'CAP', 'DEFAULT']).optional()
      .describe('检测运营商（check_callback 时使用，默认 DEFAULT）：CHINANET(电信), UNICOM(联通), CAP(腾讯), DEFAULT(自动)'),
    ticketType: z.enum(['jsapi', 'wx_card']).optional()
      .describe('票据类型（get_ticket 时使用，默认 jsapi）：jsapi(JS-SDK), wx_card(卡券)'),
  },
  handler: async (params: unknown, apiClient: WechatApiClient) => {
    const args = accountToolSchema.parse(params);

    switch (args.action) {
      case 'clear_quota': {
        await apiClient.clearQuota();
        return jsonResult({
          action: 'clear_quota',
          cleared: true,
        });
      }

      case 'get_quota': {
        if (!args.cgiPath) {
          throw new Error('查询配额需要提供 cgiPath 参数（如 /cgi-bin/message/custom/send）');
        }
        const result = await apiClient.getApiQuota(args.cgiPath);
        return jsonResult({
          action: 'get_quota',
          cgiPath: args.cgiPath,
          dailyLimit: result.quota?.daily_limit ?? null,
          used: result.quota?.used ?? null,
          remain: result.quota?.remain ?? null,
          rateLimit: result.rate_limit ?? null,
        });
      }

      case 'clear_api_quota': {
        if (!args.cgiPath) {
          throw new Error('重置指定接口配额需要提供 cgiPath 参数（如 /cgi-bin/message/custom/send）');
        }
        await apiClient.clearApiQuota(args.cgiPath);
        return jsonResult({
          action: 'clear_api_quota',
          cgiPath: args.cgiPath,
          cleared: true,
        });
      }

      case 'get_rid_info': {
        if (!args.rid) {
          throw new Error('查询 rid 详情需要提供 rid 参数');
        }
        const result = await apiClient.getRidInfo(args.rid);
        const request = result.request || {} as any;
        return jsonResult({
          action: 'get_rid_info',
          rid: args.rid,
          invokeTime: request.invoke_time
            ? new Date(request.invoke_time * 1000).toISOString()
            : null,
          costInMs: request.cost_in_ms ?? null,
          requestUrl: request.request_url || null,
          requestBody: request.request_body || null,
          responseBody: request.response_body || null,
          clientIp: request.client_ip || null,
        });
      }

      case 'get_api_domain_ip': {
        const result = await apiClient.getApiDomainIp();
        const ipList = result.ip_list || [];
        return jsonResult({
          action: 'get_api_domain_ip',
          count: ipList.length,
          ipList,
        });
      }

      case 'change_openid': {
        if (!args.fromAppId) {
          throw new Error('转换 openid 需要提供 fromAppId 参数');
        }
        if (!args.openIdList?.length) {
          throw new Error('转换 openid 需要提供非空的 openIdList 参数');
        }
        const result = await apiClient.changeOpenId(args.fromAppId, args.openIdList);
        const items = (result.result_list || []).map(item => ({
          oriOpenid: item.ori_openid,
          newOpenid: item.new_openid || null,
          error: item.err_msg || null,
        }));
        return jsonResult({
          action: 'change_openid',
          fromAppId: args.fromAppId,
          count: args.openIdList.length,
          total: args.openIdList.length,
          items,
        });
      }

      case 'get_callback_ip': {
        const result = await apiClient.getCallbackIp();
        const ipList = result.ip_list || [];
        return jsonResult({
          action: 'get_callback_ip',
          count: ipList.length,
          ipList,
        });
      }

      case 'check_callback': {
        const checkAction = args.checkAction ?? 'all';
        const checkOperator = args.checkOperator ?? 'DEFAULT';
        const result = await apiClient.checkCallback(checkAction, checkOperator);
        return jsonResult({
          action: 'check_callback',
          checkAction,
          checkOperator,
          dns: (result.dns || []).map(item => ({
            ip: item.ip,
            realOperator: item.real_operator ?? null,
          })),
          ping: (result.ping || []).map(item => ({
            ip: item.ip,
            fromOperator: item.from_operator ?? null,
            packageLoss: item.package_loss ?? null,
            time: item.time ?? null,
          })),
        });
      }

      case 'clear_quota_by_secret': {
        await apiClient.clearQuotaByAppSecret();
        return jsonResult({
          action: 'clear_quota_by_secret',
          cleared: true,
        });
      }

      case 'get_ticket': {
        const ticketType = args.ticketType ?? 'jsapi';
        const result = await apiClient.getTicket(ticketType);
        return jsonResult({
          action: 'get_ticket',
          ticketType,
          ticket: result.ticket,
          expiresIn: result.expires_in ?? null,
        });
      }

      default:
        throw new Error(`不支持的操作: ${args.action}`);
    }
  },
};
