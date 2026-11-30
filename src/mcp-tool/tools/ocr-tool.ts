import { z } from 'zod';
import { McpTool, WechatApiClient, WechatToolResult } from '../types.js';
import { jsonResult, camelizeKeys } from '../json-result.js';
import { loadFileInput } from './file-input.js';

/**
 * action → 微信接口路径
 * OCR 与图像处理接口的入参形态一致：img_url 或 multipart 的 img 二选一
 */
const VISION_PATHS = {
  idcard: '/cv/ocr/idcard',
  bankcard: '/cv/ocr/bankcard',
  driving: '/cv/ocr/driving',
  driving_license: '/cv/ocr/drivinglicense',
  biz_license: '/cv/ocr/bizlicense',
  comm: '/cv/ocr/comm',
  menu: '/cv/ocr/menu',
  ai_crop: '/cv/img/aicrop',
  qrcode: '/cv/img/qrcode',
} as const;

type VisionAction = keyof typeof VISION_PATHS;
const VISION_ACTIONS = Object.keys(VISION_PATHS) as [VisionAction, ...VisionAction[]];

/** 图片上限 2MB（官方对 aicrop 明确为 2M，OCR 系列同样按 2M 处理） */
const IMAGE_MAX_BYTES = 2 * 1024 * 1024;

const ocrToolSchema = z.object({
  action: z.enum(VISION_ACTIONS),
  imgUrl: z.string().url('imgUrl 必须是合法的 URL').optional(),
  filePath: z.string().max(512, '文件路径过长').optional(),
  fileData: z.string().max(3 * 1024 * 1024, '文件数据过大').optional(),
  fileName: z.string().max(256, '文件名过长').optional(),
  ratios: z.string().regex(/^\d+(\.\d+)?(,\d+(\.\d+)?){0,4}$/, 'ratios 格式如 "1,2.35"，最多 5 个').optional(),
});

/**
 * 微信智能接口 · OCR 识别与图像处理
 *
 * 全部为只读：识别结果只回传给调用方，不改动公众号上的任何数据。
 */
export const ocrMcpTool: McpTool = {
  name: 'wechat_ocr',
  description:
    '微信 OCR 识别与图像处理 - 身份证、银行卡、行驶证、驾驶证、营业执照、通用印刷体、菜单识别，' +
    '以及图片智能裁剪、二维码/条码识别。图片来源二选一：imgUrl（公网可访问）或 filePath/fileData。仅认证账号可用。',
  inputSchema: {
    action: z.enum(VISION_ACTIONS).describe(
      '操作类型：idcard(身份证), bankcard(银行卡), driving(行驶证), driving_license(驾驶证), ' +
      'biz_license(营业执照), comm(通用印刷体), menu(菜单), ai_crop(图片智能裁剪), qrcode(二维码/条码识别)'
    ),
    imgUrl: z.string().optional().describe('图片的公网 URL（与 filePath/fileData 二选一）'),
    filePath: z.string().optional().describe('图片本地路径（与 imgUrl/fileData 二选一，最大 2MB）'),
    fileData: z.string().optional().describe('Base64 编码的图片（与 imgUrl/filePath 二选一，最大 2MB）'),
    fileName: z.string().optional().describe('图片文件名（可选，默认 image.jpg）'),
    ratios: z.string().optional().describe('裁剪宽高比（ai_crop 时可选），多个以英文逗号分隔，最多 5 个，如 "1,2.35"'),
  },
  handler: async (params: unknown, apiClient: WechatApiClient): Promise<WechatToolResult> => {
    const args = ocrToolSchema.parse(params);
    const path = VISION_PATHS[args.action];

    const image = await loadFileInput(args, {
      defaultFileName: 'image.jpg',
      maxBytes: IMAGE_MAX_BYTES,
      label: '图片',
    });
    if (!image && !args.imgUrl) {
      throw new Error(`${args.action} 操作需要提供 imgUrl、filePath 或 fileData 之一`);
    }

    const extra: Record<string, string> = args.action === 'ai_crop' && args.ratios ? { ratios: args.ratios } : {};
    const result = await apiClient.callVision<Record<string, unknown>>(
      path,
      image ? { image } : { imgUrl: args.imgUrl },
      extra,
    );

    return jsonResult({
      action: args.action,
      source: image ? 'file' : 'url',
      result: camelizeKeys(result),
    });
  },
};
