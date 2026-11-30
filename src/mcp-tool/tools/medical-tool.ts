import { z } from 'zod';
import { McpTool, WechatApiClient, WechatToolResult } from '../types.js';
import { jsonResult } from '../json-result.js';

const redirectPageSchema = z.object({
  pageType: z.enum(['web', 'miniapp']).optional(),
  url: z.string().optional(),
  appId: z.string().optional(),
  fullPath: z.string().optional(),
});

const businessInfoSchema = z.object({
  patHospitalId: z.string().min(1, 'patHospitalId 不能为空'),
  patName: z.string().min(1, 'patName 不能为空'),
  departmentName: z.string().min(1, 'departmentName 不能为空'),
  appointmentTime: z.string().min(1, 'appointmentTime 不能为空'),
  docName: z.string().optional(),
  departmentLocation: z.string().optional(),
  memo: z.string().optional(),
  redirectPage: redirectPageSchema.optional(),
  elderRedirectPage: redirectPageSchema.optional(),
});

const medicalToolSchema = z.object({
  action: z.enum(['send_msg']),
  status: z.number().int(),
  openId: z.string().min(1, 'openId 不能为空'),
  orderId: z.string().min(1, 'orderId 不能为空'),
  msgId: z.string().min(1, 'msgId 不能为空'),
  appId: z.string().min(1, 'appId 不能为空'),
  businessId: z.number().int(),
  businessInfo: businessInfoSchema.optional(),
});

const toRedirect = (page?: z.infer<typeof redirectPageSchema>) => page && {
  page_type: page.pageType,
  url: page.url,
  app_id: page.appId,
  fullpath: page.fullPath,
};

/**
 * 微信就医助手 · 消息推送
 * 需先在公众平台申请开通就医助手能力；status 取值见就医助手开发文档
 */
export const medicalMcpTool: McpTool = {
  name: 'wechat_medical',
  description:
    '微信就医助手消息推送 - 向患者下发挂号、候诊、缴费等就医业务消息（需先申请开通就医助手能力）。',
  inputSchema: {
    action: z.enum(['send_msg']).describe('操作类型：send_msg(下发就医助手消息)'),
    status: z.number().int().describe('业务子状态（取值见微信就医助手开发文档）'),
    openId: z.string().describe('患者在本公众号下的 OpenID'),
    orderId: z.string().describe('业务订单号'),
    msgId: z.string().describe('消息唯一 ID，由调用方生成，用于幂等'),
    appId: z.string().describe('业务所属的公众号/小程序 AppID'),
    businessId: z.number().int().describe('业务类型 ID（见就医助手开发文档）'),
    businessInfo: businessInfoSchema.optional().describe(
      '业务信息：patHospitalId 院内患者 ID, patName 患者姓名, departmentName 科室, appointmentTime 就诊时间（必填），' +
      'docName 医生, departmentLocation 科室位置, memo 备注, redirectPage/elderRedirectPage 跳转页面（可选）'
    ),
  },
  handler: async (params: unknown, apiClient: WechatApiClient): Promise<WechatToolResult> => {
    const args = medicalToolSchema.parse(params);
    const info = args.businessInfo;

    await apiClient.sendChannelMsg({
      status: args.status,
      open_id: args.openId,
      order_id: args.orderId,
      msg_id: args.msgId,
      app_id: args.appId,
      business_id: args.businessId,
      ...(info ? {
        business_info: {
          pat_hospital_id: info.patHospitalId,
          pat_name: info.patName,
          department_name: info.departmentName,
          appointment_time: info.appointmentTime,
          doc_name: info.docName,
          department_location: info.departmentLocation,
          memo: info.memo,
          redirect_page: toRedirect(info.redirectPage),
          elder_redirect_page: toRedirect(info.elderRedirectPage),
        },
      } : {}),
    });

    return jsonResult({
      action: 'send_msg',
      openId: args.openId,
      orderId: args.orderId,
      msgId: args.msgId,
      sent: true,
    });
  },
};
