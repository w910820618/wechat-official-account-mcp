import { WechatApiClient } from '../../wechat/api-client.js';
import { WechatToolResult, McpTool } from '../types.js';
import { z } from 'zod';
import FormData from 'form-data';
import { mediaIdSchema, FILE_SIZE_LIMITS, validateFilePath } from '../../utils/validation.js';
import { jsonResult } from '../json-result.js';

/** 下载的素材以 base64 内联返回的上限 */
const MAX_INLINE_DOWNLOAD_BYTES = 5 * 1024 * 1024;

// 媒体上传工具参数Schema
const mediaUploadToolSchema = z.object({
  action: z.enum(['upload', 'get', 'list', 'get_hd_voice']),
  type: z.enum(['image', 'voice', 'video', 'thumb']).optional(),
  filePath: z.string().max(512, '文件路径过长').optional(),
  fileData: z.string().max(10485760, '文件数据过大').optional(), // 10MB base64 限制
  fileName: z.string().max(256, '文件名过长').optional(),
  mediaId: mediaIdSchema.optional(),
  title: z.string().max(64, '标题过长').optional(), // 视频素材的标题
  introduction: z.string().max(512, '描述过长').optional(), // 视频素材的描述
});

/**
 * 素材上传工具处理器
 */
async function handleMediaUploadTool(args: unknown, apiClient: WechatApiClient): Promise<WechatToolResult> {
  const { action, type, filePath, fileData, fileName, mediaId, title, introduction } = mediaUploadToolSchema.parse(args);

  switch (action) {
    case 'upload': {
      if (!type) {
        throw new Error('Media type is required for upload');
      }

      if (!filePath && !fileData) {
        throw new Error('Either filePath or fileData is required for upload');
      }

      let uploadData: Buffer;
      let uploadFileName: string;

      if (fileData) {
        // 从 base64 数据上传
        uploadData = Buffer.from(fileData, 'base64');
        uploadFileName = fileName || `media.${type === 'image' ? 'jpg' : type === 'voice' ? 'mp3' : type === 'video' ? 'mp4' : 'jpg'}`;
      } else {
        // 从文件路径上传
        const resolvedPath = validateFilePath(filePath!);
        const { readFile } = await import('fs/promises');
        uploadData = await readFile(resolvedPath);
        uploadFileName = fileName || resolvedPath.split('/').pop() || 'media';
      }

      // 验证文件大小
      const fileSizeLimit = FILE_SIZE_LIMITS[type];
      if (uploadData.length > fileSizeLimit) {
        const maxSizeMB = (fileSizeLimit / (1024 * 1024)).toFixed(2);
        const actualSizeMB = (uploadData.length / (1024 * 1024)).toFixed(2);
        throw new Error(`文件大小超过限制。最大允许: ${maxSizeMB}MB, 实际大小: ${actualSizeMB}MB`);
      }

      // 准备表单数据
      const formData = new FormData();
      formData.append('media', uploadData, uploadFileName);

      // 视频素材需要描述信息
      if (type === 'video' && (title || introduction)) {
        const description = {
          title: title || '视频标题',
          introduction: introduction || '视频简介'
        };
        formData.append('description', JSON.stringify(description));
      }

      const result = await apiClient.post(
        `/cgi-bin/media/upload?type=${type}`,
        formData
      ) as any;

      // thumb 类型微信返回的是 thumb_media_id，而不是 media_id
      const uploadedMediaId: string = result.media_id ?? result.thumb_media_id;

      // 保存到本地存储
      const storageManager = apiClient.getAuthManager().getStorageManager();
      await storageManager.saveMedia({
        mediaId: uploadedMediaId,
        type: result.type as 'image' | 'voice' | 'video' | 'thumb',
        createdAt: result.created_at * 1000,
        url: uploadFileName
      });

      return jsonResult({
        action: 'upload',
        mediaId: uploadedMediaId,
        type: result.type,
        fileName: uploadFileName,
        createdAt: result.created_at ? new Date(result.created_at * 1000).toISOString() : null,
        url: null,
      });
    }

    case 'get':
    case 'get_hd_voice': {
      if (!mediaId) {
        throw new Error(`${action} 需要提供 mediaId`);
      }

      const result = action === 'get'
        ? await apiClient.downloadTempMedia(mediaId)
        : await apiClient.downloadHdVoice(mediaId);

      // 视频素材微信只返回下载地址
      if (result.kind === 'video') {
        return jsonResult({
          action,
          mediaId,
          kind: 'video',
          videoUrl: result.videoUrl,
          contentType: null,
          fileName: null,
          size: null,
          dataBase64: null,
        });
      }

      // 文件内容以 base64 回传；过大的文件不内联，避免撑爆工具返回
      const inline = result.data.length <= MAX_INLINE_DOWNLOAD_BYTES;
      return jsonResult({
        action,
        mediaId,
        kind: 'file',
        videoUrl: null,
        contentType: result.contentType,
        fileName: result.fileName,
        size: result.data.length,
        dataBase64: inline ? result.data.toString('base64') : null,
        ...(inline ? {} : {
          reason: `文件 ${(result.data.length / 1024 / 1024).toFixed(2)}MB 超过内联上限 ` +
            `${MAX_INLINE_DOWNLOAD_BYTES / 1024 / 1024}MB，未返回内容`,
        }),
      });
    }

    case 'list': {
      // 微信没有“列出临时素材”的接口，不能返回 count:0 让调用方误以为素材为空
      return jsonResult({
        action: 'list',
        supported: false,
        reason: '微信没有临时素材列表接口；临时素材 3 天后失效，长期使用请改用永久素材',
      });
    }

    default:
      throw new Error(`Unknown action: ${action}`);
  }
}

/**
 * 微信公众号临时素材工具
 */
export const mediaUploadTool: McpTool = {
  name: 'wechat_media_upload',
  description: '上传和管理微信公众号临时素材（图片、语音、视频、缩略图）',
  inputSchema: {
    action: z.enum(['upload', 'get', 'list', 'get_hd_voice']).describe(
      '操作类型：upload-上传素材, get-下载临时素材（图片/语音以 base64 返回，视频返回下载地址）, ' +
      'list-列表素材（微信无此接口）, get_hd_voice-下载 JSSDK 上传的高清语音素材（speex）'
    ),
    type: z.enum(['image', 'voice', 'video', 'thumb']).optional().describe('素材类型：image-图片, voice-语音, video-视频, thumb-缩略图'),
    filePath: z.string().optional().describe('本地文件路径（upload操作可选）'),
    fileData: z.string().optional().describe('Base64编码的文件数据（upload操作可选，与filePath二选一）'),
    fileName: z.string().optional().describe('文件名（upload操作可选）'),
    mediaId: z.string().optional().describe('媒体文件ID（get、get_hd_voice 操作必需）'),
    title: z.string().optional().describe('视频素材的标题（video类型upload操作可选）'),
    introduction: z.string().optional().describe('视频素材的描述（video类型upload操作可选）')
  },
  handler: handleMediaUploadTool
};
