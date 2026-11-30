import { z } from 'zod';
import { McpTool } from '../types.js';
import { WechatApiClient } from '../../wechat/api-client.js';
import { jsonResult } from '../json-result.js';
import { loadFileInput } from './file-input.js';

const kfAccountSchema = z.string()
  .regex(/^[A-Za-z0-9_]{1,10}@[A-Za-z0-9_-]{1,30}$/, '格式：账号前缀@公众号微信号（前缀不超过 10 位字母/数字/下划线，需先在后台设置微信号）')
  .describe('客服账号（格式：账号前缀@公众号微信号）');

/** 客服头像上限：官方建议 640*640 的 jpg，这里按临时图片素材上限兜底 */
const KF_HEAD_IMG_MAX_BYTES = 5 * 1024 * 1024;

const KF_ACCOUNT_ACTIONS = ['add', 'update', 'delete', 'get_list', 'get_online_list', 'invite_worker', 'upload_head_img'] as const;

const kfAccountToolSchema = z.object({
  action: z.enum(KF_ACCOUNT_ACTIONS),
  kfAccount: kfAccountSchema.optional(),
  nickname: z.string().max(16, '客服昵称不能超过16个字符').optional().describe('客服昵称（最多16个字符）'),
  inviteWx: z.string().min(1, '被邀请的微信号不能为空').optional(),
  filePath: z.string().max(512, '文件路径过长').optional(),
  fileData: z.string().max(10485760, '文件数据过大').optional(),
  fileName: z.string().max(256, '文件名过长').optional(),
});

export const kfAccountMcpTool: McpTool = {
  name: 'wechat_kf_account',
  description:
    '微信公众号客服账号管理工具。添加、修改、删除客服账号，获取客服列表与在线客服列表，' +
    '邀请微信号绑定客服账号，设置客服头像。客服账号用于管理多客服人员。',
  inputSchema: {
    action: z.enum(KF_ACCOUNT_ACTIONS).describe(
      '操作类型：add(添加), update(修改昵称), delete(删除), get_list(客服列表), get_online_list(在线客服列表), ' +
      'invite_worker(邀请微信号绑定客服), upload_head_img(设置客服头像，覆盖原头像)'
    ),
    kfAccount: kfAccountSchema.optional(),
    nickname: z.string().max(16).optional().describe('客服昵称（最多16个字符）'),
    inviteWx: z.string().optional().describe('被邀请绑定的个人微信号（invite_worker 时必需）'),
    filePath: z.string().optional().describe('头像图片本地路径（upload_head_img 时与 fileData 二选一，jpg，建议 640*640）'),
    fileData: z.string().optional().describe('Base64 编码的头像图片（upload_head_img 时与 filePath 二选一）'),
    fileName: z.string().optional().describe('头像文件名（可选，默认 headimg.jpg）'),
  },
  handler: async (params: unknown, apiClient: WechatApiClient) => {
    const args = kfAccountToolSchema.parse(params);

    switch (args.action) {
      case 'add': {
        if (!args.kfAccount || !args.nickname) {
          throw new Error('添加客服需要提供 kfAccount 和 nickname');
        }
        await apiClient.addKfAccount(args.kfAccount, args.nickname);
        return jsonResult({
          action: 'add',
          kfAccount: args.kfAccount,
          nickname: args.nickname,
        });
      }
      case 'update': {
        if (!args.kfAccount || !args.nickname) {
          throw new Error('修改客服需要提供 kfAccount 和 nickname');
        }
        await apiClient.updateKfAccount(args.kfAccount, args.nickname);
        return jsonResult({
          action: 'update',
          kfAccount: args.kfAccount,
          nickname: args.nickname,
        });
      }
      case 'delete': {
        if (!args.kfAccount) {
          throw new Error('删除客服需要提供 kfAccount');
        }
        await apiClient.deleteKfAccount(args.kfAccount);
        return jsonResult({
          action: 'delete',
          kfAccount: args.kfAccount,
        });
      }
      case 'get_list': {
        const result = await apiClient.getKfList();
        const kfList = result.kf_list ?? [];
        return jsonResult({
          action: 'get_list',
          count: kfList.length,
          accounts: kfList.map(kf => ({
            kfAccount: kf.kf_account,
            nickname: kf.kf_nick,
            kfId: kf.kf_id,
            headImgUrl: kf.kf_headimgurl ?? null,
            kfWx: kf.kf_wx ?? null,
            kfOpenid: kf.kf_openid ?? null,
            inviteWx: kf.invite_wx ?? null,
            inviteExpireTime: kf.invite_expire_time ?? null,
            inviteStatus: kf.invite_status ?? null,
          })),
        });
      }
      case 'get_online_list': {
        const result = await apiClient.getOnlineKfList();
        const onlineList = result.kf_online_list ?? [];
        return jsonResult({
          action: 'get_online_list',
          count: onlineList.length,
          accounts: onlineList.map(kf => ({
            kfAccount: kf.kf_account,
            kfId: kf.kf_id ?? null,
            // 1=web 在线
            status: kf.status ?? null,
            acceptedCase: kf.accepted_case ?? null,
            kfOpenid: kf.kf_openid ?? null,
          })),
        });
      }
      case 'invite_worker': {
        if (!args.kfAccount || !args.inviteWx) {
          throw new Error('邀请绑定客服需要提供 kfAccount 和 inviteWx');
        }
        await apiClient.inviteKfWorker(args.kfAccount, args.inviteWx);
        return jsonResult({
          action: 'invite_worker',
          kfAccount: args.kfAccount,
          inviteWx: args.inviteWx,
          invited: true,
        });
      }
      case 'upload_head_img': {
        if (!args.kfAccount) {
          throw new Error('设置客服头像需要提供 kfAccount');
        }
        const file = await loadFileInput(args, {
          defaultFileName: 'headimg.jpg',
          maxBytes: KF_HEAD_IMG_MAX_BYTES,
          label: '头像文件',
        });
        if (!file) {
          throw new Error('设置客服头像需要提供 filePath 或 fileData');
        }

        await apiClient.uploadKfHeadImg(args.kfAccount, file.data, file.fileName);
        return jsonResult({
          action: 'upload_head_img',
          kfAccount: args.kfAccount,
          fileName: file.fileName,
          size: file.data.length,
        });
      }
      default:
        throw new Error(`不支持的操作: ${args.action}`);
    }
  },
};
