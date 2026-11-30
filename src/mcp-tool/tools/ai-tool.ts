import { z } from 'zod';
import { McpTool, WechatApiClient, WechatToolResult } from '../types.js';
import { jsonResult } from '../json-result.js';
import { loadFileInput } from './file-input.js';

const AI_ACTIONS = ['translate', 'voice_upload', 'voice_result'] as const;

/** 语音识别：只支持 mp3，16k，单声道，最大 1M */
const VOICE_MAX_BYTES = 1024 * 1024;
/** 翻译：源内容 utf8 最大 600Byte */
const TRANSLATE_MAX_BYTES = 600;

const langSchema = z.enum(['zh_CN', 'en_US']);

const aiToolSchema = z.object({
  action: z.enum(AI_ACTIONS),
  content: z.string().min(1, '翻译内容不能为空').optional(),
  from: langSchema.optional(),
  to: langSchema.optional(),
  voiceId: z.string().min(1, 'voiceId 不能为空').max(64, 'voiceId 过长').optional(),
  lang: langSchema.optional(),
  filePath: z.string().max(512, '文件路径过长').optional(),
  fileData: z.string().max(2 * 1024 * 1024, '文件数据过大').optional(),
  fileName: z.string().max(256, '文件名过长').optional(),
});

/**
 * 微信智能接口 · AI 开放接口（翻译、语音转文字）
 */
export const aiMcpTool: McpTool = {
  name: 'wechat_ai',
  description:
    '微信 AI 开放接口 - 中英互译，语音文件转文字（先 voice_upload 上传 mp3，再用同一 voiceId 调 voice_result 取识别结果）。',
  inputSchema: {
    action: z.enum(AI_ACTIONS).describe(
      '操作类型：translate(中英互译), voice_upload(上传语音文件做识别), voice_result(获取语音识别结果)'
    ),
    content: z.string().optional().describe('待翻译文本（translate 时必需，utf8 不超过 600 字节）'),
    from: langSchema.optional().describe('源语言（translate 时必需）：zh_CN 或 en_US'),
    to: langSchema.optional().describe('目标语言（translate 时必需）：zh_CN 或 en_US'),
    voiceId: z.string().optional().describe('语音唯一标识，由调用方自定义（voice_upload、voice_result 时必需，两次调用需一致）'),
    lang: langSchema.optional().describe('语音语言（voice_upload、voice_result 时可选，默认 zh_CN）'),
    filePath: z.string().optional().describe('语音文件本地路径（voice_upload 时与 fileData 二选一；mp3，16k，单声道，最大 1M）'),
    fileData: z.string().optional().describe('Base64 编码的语音文件（voice_upload 时与 filePath 二选一）'),
    fileName: z.string().optional().describe('语音文件名（可选，默认 voice.mp3）'),
  },
  handler: async (params: unknown, apiClient: WechatApiClient): Promise<WechatToolResult> => {
    const args = aiToolSchema.parse(params);

    switch (args.action) {
      case 'translate': {
        if (!args.content || !args.from || !args.to) {
          throw new Error('translate 操作需要 content、from、to 参数');
        }
        const bytes = Buffer.byteLength(args.content, 'utf8');
        if (bytes > TRANSLATE_MAX_BYTES) {
          throw new Error(`翻译内容 ${bytes} 字节，超过 ${TRANSLATE_MAX_BYTES} 字节上限，请分段翻译`);
        }
        const result = await apiClient.translateContent(args.content, args.from, args.to);
        return jsonResult({
          action: 'translate',
          from: args.from,
          to: args.to,
          fromContent: result.from_content ?? args.content,
          toContent: result.to_content ?? null,
        });
      }

      case 'voice_upload': {
        if (!args.voiceId) {
          throw new Error('voice_upload 操作需要 voiceId 参数');
        }
        const file = await loadFileInput(args, {
          defaultFileName: 'voice.mp3',
          maxBytes: VOICE_MAX_BYTES,
          label: '语音文件',
        });
        if (!file) {
          throw new Error('voice_upload 操作需要 filePath 或 fileData 参数');
        }
        await apiClient.addVoiceForRecognition(args.voiceId, file.data, file.fileName, args.lang);
        return jsonResult({
          action: 'voice_upload',
          voiceId: args.voiceId,
          lang: args.lang ?? 'zh_CN',
          size: file.data.length,
          next: '稍候用相同 voiceId 调用 voice_result 获取识别结果',
        });
      }

      case 'voice_result': {
        if (!args.voiceId) {
          throw new Error('voice_result 操作需要 voiceId 参数');
        }
        const result = await apiClient.queryVoiceRecognition(args.voiceId, args.lang);
        return jsonResult({
          action: 'voice_result',
          voiceId: args.voiceId,
          result: result.result ?? null,
        });
      }

      default:
        throw new Error(`不支持的操作: ${args.action}`);
    }
  },
};
