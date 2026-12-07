import axios, { AxiosInstance } from 'axios';
import FormData from 'form-data';
import { AuthManager } from '../auth/auth-manager.js';
import { logger } from '../utils/logger.js';

/**
 * 微信公众号 API 客户端
 * 封装微信公众号 API 调用
 */
export class WechatApiClient {
  private authManager: AuthManager;
  private httpClient: AxiosInstance;

  constructor(authManager: AuthManager) {
    this.authManager = authManager;
    this.httpClient = axios.create({
      baseURL: 'https://api.weixin.qq.com',
      timeout: 30000,
    });

    // 请求拦截器：自动添加 access_token
    // 少数接口（如 /cgi-bin/clear_quota/v2）以 AppSecret 鉴权，不得携带 access_token，
    // 调用方通过请求配置 skipAccessToken 显式跳过
    this.httpClient.interceptors.request.use(async (config) => {
      if ((config as { skipAccessToken?: boolean }).skipAccessToken) {
        return config;
      }
      if (config.url && !config.url.includes('access_token=')) {
        const tokenInfo = await this.authManager.getAccessToken();
        const separator = config.url.includes('?') ? '&' : '?';
        config.url += `${separator}access_token=${tokenInfo.accessToken}`;
      }
      return config;
    });

    // 响应拦截器：微信的业务错误是 HTTP 200 + errcode，由各方法自行抛出。
    // 非 2xx / 无响应说明请求没走完，改写 message 讲清结果，避免 axios 的
    // "Request failed with status code 501" 被误读成本服务没有实现该动作。
    this.httpClient.interceptors.response.use(
      (response) => {
        // POST 的正常响应都是 JSON 对象；非 JSON（如网关拦截页）说明结果不可信
        if (response.config?.method?.toLowerCase() === 'post' && typeof response.data === 'string') {
          const endpoint = `${response.config.method.toUpperCase()} ${(response.config.url ?? '').split('?')[0]}`;
          logger.error(`Wechat API returned non-JSON body: HTTP ${response.status} ${endpoint}`);
          throw new Error(
            `微信接口 ${endpoint} 返回 HTTP ${response.status} 但响应体不是 JSON，无法确认调用结果；` +
            '请先用读取接口核对是否已生效，不要直接重试。'
          );
        }
        return response;
      },
      (error) => {
        const { response, config } = error ?? {};
        // 只取路径：config.url 带 access_token 查询串
        const endpoint = `${config?.method?.toUpperCase()} ${(config?.url ?? '').split('?')[0]}`;

        // 超时、连接中断、或 2xx 响应被截断：请求可能已被微信执行
        if (!response || (response.status >= 200 && response.status < 300)) {
          const detail = error?.message ?? '无响应';
          logger.error(`Wechat API request failed: ${endpoint} ${detail}`);
          error.message =
            `微信接口 ${endpoint} 没有收到完整响应（${detail}）：微信可能已执行该操作，` +
            '是否产生修改无法确认；写入/发送/发布类操作请先用读取接口核对，不要直接重试。';
          throw error;
        }

        const blockedByWaf = typeof response.data === 'string' && response.data.includes('waf.tencent.com');
        logger.error(`Wechat API request failed: HTTP ${response.status} ${endpoint}${blockedByWaf ? ' (WAF)' : ''}`);

        if (blockedByWaf) {
          error.message =
            `微信接口 ${endpoint} 被网关 WAF 拦截（HTTP ${response.status}）：请求未到达微信接口，没有 errcode/rid，本次调用未产生修改。` +
            (endpoint.includes('/cgi-bin/draft/')
              ? '通常是正文里的代码样本触发了内容拦截，请告知用户，由用户决定如何调整正文后再重试，不要自行改写或用占位内容试探。'
              : '');
        } else if (response.status >= 500) {
          const errcode = typeof response.data === 'object' && response.data !== null
            ? (response.data as { errcode?: number }).errcode
            : undefined;
          error.message =
            `微信接口 ${endpoint} 返回 HTTP ${response.status}：网关没有拿到可用响应，微信后端可能已执行该操作，` +
            '是否产生修改无法确认；请先用读取接口核对，不要直接重试。' +
            (errcode !== undefined ? ` 响应 errcode: ${errcode}` : '');
        } else {
          error.message = `微信接口 ${endpoint} 返回 HTTP ${response.status}：请求未到达微信业务接口，没有 errcode/rid。`;
        }
        throw error;
      }
    );
  }

  getAuthManager(): AuthManager {
    return this.authManager;
  }

  /**
   * 上传临时素材
   */
  async uploadMedia(params: {
    type: 'image' | 'voice' | 'video' | 'thumb';
    media: Buffer;
    fileName: string;
    title?: string;
    introduction?: string;
  }): Promise<{ mediaId: string; type: string; createdAt: number; url?: string }> {
    try {
      const formData = new FormData();
      formData.append('media', params.media, params.fileName);
      
      if (params.type === 'video') {
        const description = {
          title: params.title || 'Video',
          introduction: params.introduction || '',
        };
        formData.append('description', JSON.stringify(description));
      }

      const response = await this.httpClient.post(
        `/cgi-bin/media/upload?type=${params.type}`,
        formData,
        {
          headers: {
            ...formData.getHeaders(),
          },
        }
      );

      if (response.data.errcode) {
        throw new Error(`Upload failed: ${response.data.errmsg} (${response.data.errcode})`);
      }

      return {
        // thumb 类型微信返回的是 thumb_media_id
        mediaId: response.data.media_id ?? response.data.thumb_media_id,
        type: response.data.type,
        createdAt: response.data.created_at * 1000,
        url: response.data.url,
      };
    } catch (error) {
      logger.error('Failed to upload media:', (error as any)?.message ?? String(error));
      throw error;
    }
  }

  /**
   * 获取临时素材
   */
  async getMedia(mediaId: string): Promise<Buffer> {
    try {
      const response = await this.httpClient.get(
        `/cgi-bin/media/get?media_id=${mediaId}`,
        {
          responseType: 'arraybuffer',
        }
      );

      return Buffer.from(response.data);
    } catch (error) {
      logger.error('Failed to get media:', (error as any)?.message ?? String(error));
      throw error;
    }
  }

  /**
   * 新增永久图文素材
   */
  async addNews(articles: Array<{
    title: string;
    author?: string;
    digest?: string;
    content: string;
    content_source_url?: string;
    thumb_media_id: string;
    show_cover_pic?: number;
    need_open_comment?: number;
    only_fans_can_comment?: number;
  }>): Promise<{ mediaId: string }> {
    try {
      const response = await this.httpClient.post('/cgi-bin/material/add_news', {
        articles,
      });

      if (response.data.errcode) {
        throw new Error(`Add news failed: ${response.data.errmsg} (${response.data.errcode})`);
      }

      return {
        mediaId: response.data.media_id,
      };
    } catch (error) {
      logger.error('Failed to add news:', (error as any)?.message ?? String(error));
      throw error;
    }
  }

  /**
   * 新增草稿
   */
  async addDraft(articles: Array<{
    title: string;
    author?: string;
    digest?: string;
    content: string;
    contentSourceUrl?: string;
    thumbMediaId: string;
    showCoverPic?: number;
    needOpenComment?: number;
    onlyFansCanComment?: number;
  }>): Promise<{ mediaId: string }> {
    try {
      const response = await this.httpClient.post('/cgi-bin/draft/add', {
        articles,
      });

      if (response.data.errcode) {
        throw new Error(`Add draft failed: ${response.data.errmsg} (${response.data.errcode})`);
      }

      return {
        mediaId: response.data.media_id,
      };
    } catch (error) {
      logger.error('Failed to add draft:', (error as any)?.message ?? String(error));
      throw error;
    }
  }

  /**
   * 发布接口
   */
  async publishDraft(mediaId: string): Promise<{ publishId: string; msgDataId: string }> {
    try {
      const response = await this.httpClient.post('/cgi-bin/freepublish/submit', {
        media_id: mediaId,
      });

      if (response.data.errcode) {
        throw new Error(`Publish failed: ${response.data.errmsg} (${response.data.errcode})`);
      }

      return {
        publishId: response.data.publish_id,
        msgDataId: response.data.msg_data_id,
      };
    } catch (error) {
      logger.error('Failed to publish draft:', (error as any)?.message ?? String(error));
      throw error;
    }
  }

  /**
   * 新增永久素材（图片/语音/视频/缩略图）
   * 用于封面上传等场景，返回 media_id 可在图文消息中引用
   */
  async addPermanentMaterial(params: {
    type: 'image' | 'voice' | 'video' | 'thumb';
    media: Buffer;
    fileName: string;
    title?: string;
    introduction?: string;
  }): Promise<{ mediaId: string; url?: string }> {
    try {
      const formData = new FormData();
      formData.append('media', params.media, params.fileName);

      if (params.type === 'video') {
        const description = {
          title: params.title || params.fileName,
          introduction: params.introduction || '',
        };
        formData.append('description', JSON.stringify(description));
      }

      const response = await this.httpClient.post(
        `/cgi-bin/material/add_material?type=${params.type}`,
        formData,
        {
          headers: {
            ...formData.getHeaders(),
          },
        }
      );

      if (response.data.errcode) {
        throw new Error(`Add permanent material failed: ${response.data.errmsg} (${response.data.errcode})`);
      }

      return {
        mediaId: response.data.media_id,
        url: response.data.url,
      };
    } catch (error) {
      logger.error('Failed to add permanent material:', (error as any)?.message ?? String(error));
      throw error;
    }
  }

  /**
   * 上传图文消息图片
   */
  async uploadImg(formData: FormData): Promise<{ url: string; errcode?: number; errmsg?: string }> {
    try {
      const response = await this.httpClient.post(
        '/cgi-bin/media/uploadimg',
        formData,
        {
          headers: {
            ...formData.getHeaders(),
          },
        }
      );

      return response.data;
    } catch (error) {
      logger.error('Failed to upload image:', (error as any)?.message ?? String(error));
      throw error;
    }
  }

  /**
   * 通用 GET 请求
   */
  async get(path: string, params?: Record<string, unknown>): Promise<unknown> {
    try {
      const response = await this.httpClient.get(path, { params });
      
      if (response.data.errcode && response.data.errcode !== 0) {
        throw new Error(`API Error: ${response.data.errmsg} (${response.data.errcode})`);
      }
      
      return response.data;
    } catch (error) {
      logger.error(`GET ${path} failed:`, (error as any)?.message ?? String(error));
      throw error;
    }
  }

  /**
   * 通用 POST 请求
   */
  async post(path: string, data?: unknown): Promise<unknown> {
    try {
      const response = await this.httpClient.post(path, data);

      if (response.data.errcode && response.data.errcode !== 0) {
        throw new Error(`API Error: ${response.data.errmsg} (${response.data.errcode})`);
      }

      return response.data;
    } catch (error) {
      logger.error(`POST ${path} failed:`, (error as any)?.message ?? String(error));
      throw error;
    }
  }

  // ==================== 用户管理 API ====================

  /**
   * 获取用户列表
   */
  async getUserList(nextOpenId?: string): Promise<{
    total: number;
    count: number;
    data: { openid: string[] };
    nextOpenid: string;
  }> {
    try {
      const params = nextOpenId ? { next_openid: nextOpenId } : {};
      const response = await this.httpClient.get('/cgi-bin/user/get', { params });

      if (response.data.errcode && response.data.errcode !== 0) {
        throw new Error(`Get user list failed: ${response.data.errmsg} (${response.data.errcode})`);
      }

      return {
        total: response.data.total,
        count: response.data.count,
        data: { openid: response.data.data?.openid ?? [] },
        // 微信返回 next_openid；这里统一转成 camelCase 供工具层使用
        nextOpenid: response.data.next_openid ?? '',
      };
    } catch (error) {
      logger.error('Failed to get user list:', (error as any)?.message ?? String(error));
      throw error;
    }
  }

  /**
   * 获取用户基本信息
   */
  /**
   * 把微信返回的用户资料（snake_case）转换为工具层的 camelCase。
   * 微信字段：headimgurl / subscribe_time / unionid / groupid / tagid_list
   */
  private normalizeUserInfo(raw: any): Record<string, unknown> {
    return {
      subscribe: raw.subscribe,
      openid: raw.openid,
      nickname: raw.nickname,
      sex: raw.sex,
      language: raw.language,
      city: raw.city,
      province: raw.province,
      country: raw.country,
      headImgUrl: raw.headimgurl ?? null,
      subscribeTime: raw.subscribe_time ?? null,
      unionId: raw.unionid ?? null,
      remark: raw.remark ?? null,
      groupId: raw.groupid ?? null,
      tagidList: raw.tagid_list ?? [],
      subscribeScene: raw.subscribe_scene ?? null,
      qrScene: raw.qr_scene ?? null,
      qrSceneStr: raw.qr_scene_str ?? null,
    };
  }

  async getUserInfo(openId: string, lang: 'zh_CN' | 'zh_TW' | 'en' = 'zh_CN'): Promise<{
    subscribe: number;
    openid: string;
    nickname: string;
    sex: number;
    language: string;
    city: string;
    province: string;
    country: string;
    headImgUrl: string;
    subscribeTime: number;
    unionId?: string;
    remark?: string;
    groupId?: number;
    tagidList?: number[];
    subscribeScene?: string;
    qrScene?: number;
    qrSceneStr?: string;
  }> {
    try {
      const response = await this.httpClient.get('/cgi-bin/user/info', {
        params: { openid: openId, lang }
      });

      if (response.data.errcode && response.data.errcode !== 0) {
        throw new Error(`Get user info failed: ${response.data.errmsg} (${response.data.errcode})`);
      }

      return this.normalizeUserInfo(response.data) as any;
    } catch (error) {
      logger.error('Failed to get user info:', (error as any)?.message ?? String(error));
      throw error;
    }
  }

  /**
   * 批量获取用户信息
   */
  async batchGetUserInfo(userList: string[], lang: 'zh_CN' | 'zh_TW' | 'en' = 'zh_CN'): Promise<{
    user_info_list: Array<{
      subscribe: number;
      openid: string;
      nickname: string;
      sex: number;
      language: string;
      city: string;
      province: string;
      country: string;
      headImgUrl: string;
      subscribeTime: number;
      unionId?: string;
      remark?: string;
      groupId?: number;
      tagidList?: number[];
      subscribeScene?: string;
      qrScene?: number;
      qrSceneStr?: string;
    }>;
  }> {
    try {
      const response = await this.httpClient.post('/cgi-bin/user/info/batchget', {
        user_list: userList.map(openid => ({ openid, lang }))
      });

      if (response.data.errcode && response.data.errcode !== 0) {
        throw new Error(`Batch get user info failed: ${response.data.errmsg} (${response.data.errcode})`);
      }

      return {
        user_info_list: (response.data.user_info_list ?? []).map((u: any) => this.normalizeUserInfo(u)),
      } as any;
    } catch (error) {
      logger.error('Failed to batch get user info:', (error as any)?.message ?? String(error));
      throw error;
    }
  }

  /**
   * 设置用户备注名
   */
  async updateUserRemark(openId: string, remark: string): Promise<{ errcode: number; errmsg: string }> {
    try {
      const response = await this.httpClient.post('/cgi-bin/user/info/updateremark', {
        openid: openId,
        remark
      });

      if (response.data.errcode && response.data.errcode !== 0) {
        throw new Error(`Update user remark failed: ${response.data.errmsg} (${response.data.errcode})`);
      }

      return response.data;
    } catch (error) {
      logger.error('Failed to update user remark:', (error as any)?.message ?? String(error));
      throw error;
    }
  }

  /**
   * 获取用户增减数据
   */
  async getUserSummary(beginDate: string, endDate: string): Promise<{
    list: Array<{
      ref_date: string;
      user_source: number;
      new_user: number;
      cancel_user: number;
    }>;
  }> {
    try {
      return await this.postDatacube('getusersummary', beginDate, endDate);
    } catch (error) {
      logger.error('Failed to get user summary:', (error as any)?.message ?? String(error));
      throw error;
    }
  }

  /**
   * 获取累计用户数据
   */
  async getUserCumulate(beginDate: string, endDate: string): Promise<{
    list: Array<{
      ref_date: string;
      cumulate_user: number;
    }>;
  }> {
    try {
      return await this.postDatacube('getusercumulate', beginDate, endDate);
    } catch (error) {
      logger.error('Failed to get user cumulate:', (error as any)?.message ?? String(error));
      throw error;
    }
  }

  // ==================== 标签管理 API ====================

  /**
   * 创建标签
   */
  async createTag(name: string): Promise<{ tag: { id: number; name: string } }> {
    try {
      const response = await this.httpClient.post('/cgi-bin/tags/create', { tag: { name } });

      if (response.data.errcode && response.data.errcode !== 0) {
        throw new Error(`Create tag failed: ${response.data.errmsg} (${response.data.errcode})`);
      }

      return response.data;
    } catch (error) {
      logger.error('Failed to create tag:', (error as any)?.message ?? String(error));
      throw error;
    }
  }

  /**
   * 获取标签列表
   */
  async getTags(): Promise<{ tags: Array<{ id: number; name: string; count: number }> }> {
    try {
      const response = await this.httpClient.get('/cgi-bin/tags/get');

      if (response.data.errcode && response.data.errcode !== 0) {
        throw new Error(`Get tags failed: ${response.data.errmsg} (${response.data.errcode})`);
      }

      return response.data;
    } catch (error) {
      logger.error('Failed to get tags:', (error as any)?.message ?? String(error));
      throw error;
    }
  }

  /**
   * 编辑标签
   */
  async updateTag(tagId: number, name: string): Promise<{ errcode: number; errmsg: string }> {
    try {
      const response = await this.httpClient.post('/cgi-bin/tags/update', { tag: { id: tagId, name } });

      if (response.data.errcode && response.data.errcode !== 0) {
        throw new Error(`Update tag failed: ${response.data.errmsg} (${response.data.errcode})`);
      }

      return response.data;
    } catch (error) {
      logger.error('Failed to update tag:', (error as any)?.message ?? String(error));
      throw error;
    }
  }

  /**
   * 删除标签
   */
  async deleteTag(tagId: number): Promise<{ errcode: number; errmsg: string }> {
    try {
      const response = await this.httpClient.post('/cgi-bin/tags/delete', { tag: { id: tagId } });

      if (response.data.errcode && response.data.errcode !== 0) {
        throw new Error(`Delete tag failed: ${response.data.errmsg} (${response.data.errcode})`);
      }

      return response.data;
    } catch (error) {
      logger.error('Failed to delete tag:', (error as any)?.message ?? String(error));
      throw error;
    }
  }

  /**
   * 批量为用户打标签
   */
  async batchTagging(openIdList: string[], tagId: number): Promise<{ errcode: number; errmsg: string }> {
    try {
      const response = await this.httpClient.post('/cgi-bin/tags/members/batchtagging', {
        openid_list: openIdList,
        tagid: tagId
      });

      if (response.data.errcode && response.data.errcode !== 0) {
        const failed: string[] = response.data.fail_openid_list ?? [];
        throw new Error(
          `Batch tagging failed: ${response.data.errmsg} (${response.data.errcode})` +
          (failed.length ? `；失败的 openid：${failed.join(',')}` : '')
        );
      }

      return response.data;
    } catch (error) {
      logger.error('Failed to batch tagging:', (error as any)?.message ?? String(error));
      throw error;
    }
  }

  /**
   * 批量为用户取消标签
   */
  async batchUntagging(openIdList: string[], tagId: number): Promise<{ errcode: number; errmsg: string }> {
    try {
      const response = await this.httpClient.post('/cgi-bin/tags/members/batchuntagging', {
        openid_list: openIdList,
        tagid: tagId
      });

      if (response.data.errcode && response.data.errcode !== 0) {
        const failed: string[] = response.data.fail_openid_list ?? [];
        throw new Error(
          `Batch untagging failed: ${response.data.errmsg} (${response.data.errcode})` +
          (failed.length ? `；失败的 openid：${failed.join(',')}` : '')
        );
      }

      return response.data;
    } catch (error) {
      logger.error('Failed to batch untagging:', (error as any)?.message ?? String(error));
      throw error;
    }
  }

  /**
   * 获取标签下用户列表
   */
  async getTagUsers(tagId: number, nextOpenId?: string): Promise<{
    count: number;
    data: { openid: string[] };
    next_openid: string;
  }> {
    try {
      const params: any = { tagid: tagId };
      if (nextOpenId) params.next_openid = nextOpenId;

      const response = await this.httpClient.post('/cgi-bin/user/tag/get', params);

      if (response.data.errcode && response.data.errcode !== 0) {
        throw new Error(`Get tag users failed: ${response.data.errmsg} (${response.data.errcode})`);
      }

      return response.data;
    } catch (error) {
      logger.error('Failed to get tag users:', (error as any)?.message ?? String(error));
      throw error;
    }
  }

  // ==================== 自定义菜单 API ====================

  /**
   * 创建自定义菜单
   */
  async createMenu(menuData: {
    button: Array<{
      type?: string;
      name: string;
      key?: string;
      url?: string;
      mediaId?: string;
      sub_button?: Array<any>;
    }>;
  }): Promise<{ errcode: number; errmsg: string }> {
    try {
      const response = await this.httpClient.post('/cgi-bin/menu/create', this.buildMenuPayload(menuData));

      if (response.data.errcode && response.data.errcode !== 0) {
        throw new Error(`Create menu failed: ${response.data.errmsg} (${response.data.errcode})`);
      }

      return response.data;
    } catch (error) {
      logger.error('Failed to create menu:', (error as any)?.message ?? String(error));
      throw error;
    }
  }

  /**
   * 菜单按钮按微信字段原样透传（appid/pagepath/article_id/media_id 都是接口字段），
   * 仅兼容旧调用方传入的 camelCase mediaId，并递归处理 sub_button。
   */
  private buildMenuPayload(menuData: {
    button: Array<{ type?: string; name: string; key?: string; url?: string; mediaId?: string; sub_button?: Array<any> }>;
  }): Record<string, unknown> {
    const mapButton = (btn: any): Record<string, unknown> => {
      const { mediaId, ...rest } = btn;
      const out: Record<string, unknown> = { ...rest };
      if (mediaId !== undefined && out.media_id === undefined) out.media_id = mediaId;
      if (Array.isArray(btn.sub_button)) out.sub_button = btn.sub_button.map(mapButton);
      return out;
    };

    return { button: menuData.button.map(mapButton) };
  }

  /**
   * 查询自定义菜单
   */
  async getMenu(): Promise<{
    menu: {
      button: Array<any>;
    };
    conditionalmenu?: Array<any>;
  }> {
    try {
      const response = await this.httpClient.get('/cgi-bin/menu/get');

      if (response.data.errcode && response.data.errcode !== 0) {
        throw new Error(`Get menu failed: ${response.data.errmsg} (${response.data.errcode})`);
      }

      return response.data;
    } catch (error) {
      logger.error('Failed to get menu:', (error as any)?.message ?? String(error));
      throw error;
    }
  }

  /**
   * 删除自定义菜单
   */
  async deleteMenu(): Promise<{ errcode: number; errmsg: string }> {
    try {
      const response = await this.httpClient.post('/cgi-bin/menu/delete');

      if (response.data.errcode && response.data.errcode !== 0) {
        throw new Error(`Delete menu failed: ${response.data.errmsg} (${response.data.errcode})`);
      }

      return response.data;
    } catch (error) {
      logger.error('Failed to delete menu:', (error as any)?.message ?? String(error));
      throw error;
    }
  }

  /**
   * 创建个性化菜单
   */
  async addConditionalMenu(menuData: {
    button: Array<any>;
    matchrule: {
      tag_id?: number;
      sex?: string;
      country?: string;
      province?: string;
      city?: string;
      client_platform_type?: number;
      language?: string;
    };
  }): Promise<{ menuid: number; errcode: number; errmsg: string }> {
    try {
      const response = await this.httpClient.post('/cgi-bin/menu/addconditional', {
        ...this.buildMenuPayload(menuData),
        matchrule: menuData.matchrule,
      });

      if (response.data.errcode && response.data.errcode !== 0) {
        throw new Error(`Add conditional menu failed: ${response.data.errmsg} (${response.data.errcode})`);
      }

      return response.data;
    } catch (error) {
      logger.error('Failed to add conditional menu:', (error as any)?.message ?? String(error));
      throw error;
    }
  }

  /**
   * 删除个性化菜单
   */
  async deleteConditionalMenu(menuId: number): Promise<{ errcode: number; errmsg: string }> {
    try {
      const response = await this.httpClient.post('/cgi-bin/menu/delconditional', { menuid: menuId });

      if (response.data.errcode && response.data.errcode !== 0) {
        throw new Error(`Delete conditional menu failed: ${response.data.errmsg} (${response.data.errcode})`);
      }

      return response.data;
    } catch (error) {
      logger.error('Failed to delete conditional menu:', (error as any)?.message ?? String(error));
      throw error;
    }
  }

  /**
   * 获取自定义菜单配置
   */
  async getSelfMenuInfo(): Promise<{
    selfmenu_info: {
      button: Array<any>;
    };
  }> {
    try {
      const response = await this.httpClient.get('/cgi-bin/get_current_selfmenu_info');

      if (response.data.errcode && response.data.errcode !== 0) {
        throw new Error(`Get self menu info failed: ${response.data.errmsg} (${response.data.errcode})`);
      }

      return response.data;
    } catch (error) {
      logger.error('Failed to get self menu info:', (error as any)?.message ?? String(error));
      throw error;
    }
  }

  // ==================== 模板消息 API ====================

  /**
   * 发送模板消息
   */
  async sendTemplateMessage(data: {
    touser: string;
    templateId: string;
    url?: string;
    topcolor?: string;
    data: Record<string, { value: string; color?: string }>;
  }): Promise<{ errcode: number; errmsg: string; msgid: number }> {
    try {
      const body: Record<string, unknown> = {
        touser: data.touser,
        template_id: data.templateId,
        data: data.data,
      };
      if (data.url !== undefined) body.url = data.url;
      if (data.topcolor !== undefined) body.topcolor = data.topcolor;

      const response = await this.httpClient.post('/cgi-bin/message/template/send', body);

      if (response.data.errcode && response.data.errcode !== 0) {
        throw new Error(`Send template message failed: ${response.data.errmsg} (${response.data.errcode})`);
      }

      return {
        errcode: response.data.errcode ?? 0,
        errmsg: response.data.errmsg ?? 'ok',
        msgid: response.data.msgid,
      };
    } catch (error) {
      logger.error('Failed to send template message:', (error as any)?.message ?? String(error));
      throw error;
    }
  }

  /**
   * 获取模板列表
   */
  async getAllPrivateTemplates(): Promise<{
    template_list: Array<{
      templateId: string;
      title: string;
      content: string;
      example: string;
    }>;
  }> {
    try {
      const response = await this.httpClient.get('/cgi-bin/template/get_all_private_template');

      if (response.data.errcode && response.data.errcode !== 0) {
        throw new Error(`Get templates failed: ${response.data.errmsg} (${response.data.errcode})`);
      }

      return {
        template_list: (response.data.template_list ?? []).map((t: any) => ({
          templateId: t.template_id,
          title: t.title,
          content: t.content,
          example: t.example,
        })),
      };
    } catch (error) {
      logger.error('Failed to get templates:', (error as any)?.message ?? String(error));
      throw error;
    }
  }

  /**
   * 删除模板
   */
  async deletePrivateTemplate(templateId: string): Promise<{ errcode: number; errmsg: string }> {
    try {
      const response = await this.httpClient.post('/cgi-bin/template/del_private_template', {
        template_id: templateId
      });

      if (response.data.errcode && response.data.errcode !== 0) {
        throw new Error(`Delete template failed: ${response.data.errmsg} (${response.data.errcode})`);
      }

      return response.data;
    } catch (error) {
      logger.error('Failed to delete template:', (error as any)?.message ?? String(error));
      throw error;
    }
  }

  /**
   * 获取行业信息
   */
  async getTemplateIndustry(): Promise<{
    primary_industry: { firstClass: string; secondClass: string };
    secondary_industry: { firstClass: string; secondClass: string };
  }> {
    try {
      const response = await this.httpClient.get('/cgi-bin/template/get_industry');

      if (response.data.errcode && response.data.errcode !== 0) {
        throw new Error(`Get template industry failed: ${response.data.errmsg} (${response.data.errcode})`);
      }

      const mapIndustry = (raw: any) => raw
        ? { firstClass: raw.first_class ?? null, secondClass: raw.second_class ?? null }
        : { firstClass: null, secondClass: null };

      return {
        primary_industry: mapIndustry(response.data.primary_industry),
        secondary_industry: mapIndustry(response.data.secondary_industry),
      } as any;
    } catch (error) {
      logger.error('Failed to get template industry:', (error as any)?.message ?? String(error));
      throw error;
    }
  }

  // ==================== 客服消息 API ====================

  /**
   * 发送客服消息
   */
  async sendCustomMessage(data: {
    touser: string;
    msgtype: 'text' | 'image' | 'voice' | 'video' | 'music' | 'news' | 'mpnews' | 'wxcard';
    text?: { content: string };
    image?: { mediaId: string };
    voice?: { mediaId: string };
    video?: { mediaId: string; thumbMediaId: string; title?: string; description?: string };
    music?: { title: string; description: string; musicurl: string; hqmusicurl: string; thumbMediaId?: string };
    news?: { articles: Array<any> };
    mpnews?: { mediaId: string };
    wxcard?: { cardId: string };
  }): Promise<{ errcode: number; errmsg: string }> {
    try {
      const body: Record<string, unknown> = {
        touser: data.touser,
        ...this.buildMessagePayload(data),
      };

      const response = await this.httpClient.post('/cgi-bin/message/custom/send', body);

      if (response.data.errcode && response.data.errcode !== 0) {
        throw new Error(`Send custom message failed: ${response.data.errmsg} (${response.data.errcode})`);
      }

      return response.data;
    } catch (error) {
      logger.error('Failed to send custom message:', (error as any)?.message ?? String(error));
      throw error;
    }
  }

  /**
   * 获取客服聊天记录
   */
  async getCustomMessageRecords(startTime: number, endTime: number, msgId?: number, number?: number): Promise<{
    records: Array<{
      worker: string;
      openid: string;
      opercode: number;
      time: number;
      text: string;
    }>;
    msgid: number;
    number: number;
    errmsg: string;
    errcode: number;
  }> {
    try {
      if (endTime - startTime > 86400) {
        throw new Error('客服聊天记录单次最多查询 24 小时（endTime - startTime ≤ 86400 秒）');
      }

      const data: any = {
        starttime: startTime,
        endtime: endTime
      };
      if (msgId !== undefined) data.msgid = msgId;
      if (number !== undefined) data.number = number;

      const response = await this.httpClient.post('/customservice/msgrecord/getmsglist', data);

      if (response.data.errcode && response.data.errcode !== 0) {
        throw new Error(`Get custom message records failed: ${response.data.errmsg} (${response.data.errcode})`);
      }

      return {
        records: response.data.recordlist ?? [],
        msgid: response.data.msgid ?? 0,
        number: response.data.number ?? 0,
        errcode: response.data.errcode ?? 0,
        errmsg: response.data.errmsg ?? 'ok',
      };
    } catch (error) {
      logger.error('Failed to get custom message records:', (error as any)?.message ?? String(error));
      throw error;
    }
  }

  /**
   * 获取永久素材：图片/语音/缩略图返回二进制内容，图文/视频返回 JSON。
   * 用 arraybuffer 接收并按 Content-Type 判断，不把二进制当 JSON 解析。
   */
  async getPermanentMaterial(mediaId: string): Promise<Record<string, any> | { binary: true }> {
    const response = await this.httpClient.post(
      '/cgi-bin/material/get_material',
      { media_id: mediaId },
      { responseType: 'arraybuffer' },
    );
    const contentType = String(response.headers?.['content-type'] ?? '');
    const text = Buffer.from(response.data as ArrayBuffer).toString('utf8');

    if (contentType.includes('json') || /^\s*\{/.test(text)) {
      const parsed = JSON.parse(text);
      if (parsed.errcode && parsed.errcode !== 0) {
        throw new Error(`Get material failed: ${parsed.errmsg} (${parsed.errcode})`);
      }
      return parsed;
    }

    return { binary: true };
  }

  // ==================== 数据统计 API ====================

  /**
   * datacube 接口统一为 POST /datacube/<name>，日期区间走 JSON body。
   * 旧实现误用 GET /cgi-bin/datacube/<name>，该路径不存在（实测 404）。
   */
  private async postDatacube(name: string, beginDate: string, endDate: string): Promise<any> {
    const now = new Date();
    const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    if (endDate >= today) {
      throw new Error(`datacube 接口的 endDate 最晚为昨日（收到 ${endDate}）`);
    }

    const response = await this.httpClient.post(`/datacube/${name}`, {
      begin_date: beginDate,
      end_date: endDate,
    });

    if (response.data.errcode && response.data.errcode !== 0) {
      throw new Error(`Get ${name} failed: ${response.data.errmsg} (${response.data.errcode})`);
    }

    // 文档示例把 is_delay 写成字符串，统一成 boolean，避免 "false" 被当成真值
    if (response.data && typeof response.data === 'object' && 'is_delay' in response.data) {
      response.data.is_delay = response.data.is_delay === true || response.data.is_delay === 'true';
    }

    return response.data;
  }

  /**
   * 获取图文群发每日数据
   * @deprecated 官方已标注「本接口已停止维护」，请改用 getArticleRead / getArticleShare / getBizSummary / getArticleTotalDetail
   */
  async getArticleSummary(beginDate: string, endDate: string): Promise<{
    list: Array<{
      ref_date: string;
      msgid: string;
      title: string;
      int_page_read_user: number;
      int_page_read_count: number;
      ori_page_read_user: number;
      ori_page_read_count: number;
      share_user: number;
      share_count: number;
      add_to_fav_user: number;
      add_to_fav_count: number;
    }>;
  }> {
    try {
      return await this.postDatacube('getarticlesummary', beginDate, endDate);
    } catch (error) {
      logger.error('Failed to get article summary:', (error as any)?.message ?? String(error));
      throw error;
    }
  }

  /**
   * 获取图文群发总数据
   * @deprecated 官方已标注「本接口已停止维护」，请改用 getArticleTotalDetail
   */
  async getArticleTotal(beginDate: string, endDate: string): Promise<{
    list: Array<{
      ref_date: string;
      msgid: string;
      title: string;
      details: Array<{
        stat_date: string;
        target_user: number;
        int_page_read_user: number;
        int_page_read_count: number;
        ori_page_read_user: number;
        ori_page_read_count: number;
        share_user: number;
        share_count: number;
        add_to_fav_user: number;
        add_to_fav_count: number;
      }>;
    }>;
  }> {
    try {
      return await this.postDatacube('getarticletotal', beginDate, endDate);
    } catch (error) {
      logger.error('Failed to get article total:', (error as any)?.message ?? String(error));
      throw error;
    }
  }

  /**
   * 获取图文统计数据
   * @deprecated 官方已标注「本接口已停止维护」，请改用 getArticleRead / getBizSummary
   */
  async getUserRead(beginDate: string, endDate: string): Promise<{
    list: Array<{
      ref_date: string;
      user_source: number;
      int_page_read_user: number;
      int_page_read_count: number;
      ori_page_read_user: number;
      ori_page_read_count: number;
      share_user: number;
      share_count: number;
      add_to_fav_user: number;
      add_to_fav_count: number;
    }>;
  }> {
    try {
      return await this.postDatacube('getuserread', beginDate, endDate);
    } catch (error) {
      logger.error('Failed to get user read:', (error as any)?.message ?? String(error));
      throw error;
    }
  }

  /**
   * 获取图文分享转发数据
   * @deprecated 官方已标注「本接口已停止维护」，请改用 getArticleShare
   */
  async getUserShare(beginDate: string, endDate: string): Promise<{
    list: Array<{
      ref_date: string;
      share_scene: number;
      share_user: number;
      share_count: number;
    }>;
  }> {
    try {
      return await this.postDatacube('getusershare', beginDate, endDate);
    } catch (error) {
      logger.error('Failed to get user share:', (error as any)?.message ?? String(error));
      throw error;
    }
  }

  /**
   * 获取消息发送概况数据
   */
  async getUpstreamMessage(beginDate: string, endDate: string): Promise<{
    list: Array<{
      ref_date: string;
      msg_type: number;
      msg_user: number;
      msg_count: number;
    }>;
  }> {
    try {
      return await this.postDatacube('getupstreammsg', beginDate, endDate);
    } catch (error) {
      logger.error('Failed to get upstream message:', (error as any)?.message ?? String(error));
      throw error;
    }
  }

  /**
   * 获取接口分析数据
   */
  async getInterfaceSummary(beginDate: string, endDate: string): Promise<{
    list: Array<{
      ref_date: string;
      callback_count: number;
      fail_count: number;
      total_time_cost: number;
      max_time_cost: number;
    }>;
  }> {
    try {
      return await this.postDatacube('getinterfacesummary', beginDate, endDate);
    } catch (error) {
      logger.error('Failed to get interface summary:', (error as any)?.message ?? String(error));
      throw error;
    }
  }

  /**
   * 获取接口分析分时数据
   */
  async getInterfaceSummaryHour(beginDate: string, endDate: string): Promise<{
    list: Array<{
      ref_date: string;
      ref_hour: number;
      callback_count: number;
      fail_count: number;
      total_time_cost: number;
      max_time_cost: number;
    }>;
  }> {
    try {
      return await this.postDatacube('getinterfacesummaryhour', beginDate, endDate);
    } catch (error) {
      logger.error('Failed to get interface summary hour:', (error as any)?.message ?? String(error));
      throw error;
    }
  }

  // ==================== 发表内容数据统计 API（新接口，数据自 2025-11-01 起） ====================

  /**
   * 获取发表内容每日阅读数据
   * 注意：日期范围仅支持查询 1 天，仅认证账号可调用
   */
  async getArticleRead(beginDate: string, endDate: string): Promise<{
    list: Array<{
      ref_date: string;
      msgid: string;
      detail: {
        read_user: number;
        read_user_source: Array<{ user_count: number; scene_desc: string }>;
      };
    }>;
    is_delay: boolean;
  }> {
    try {
      return await this.postDatacube('getarticleread', beginDate, endDate);
    } catch (error) {
      logger.error('Failed to get article read:', (error as any)?.message ?? String(error));
      throw error;
    }
  }

  /**
   * 获取发表内容每日分享数据
   * 注意：日期范围仅支持查询 1 天，仅认证账号可调用
   */
  async getArticleShare(beginDate: string, endDate: string): Promise<{
    list: Array<{
      ref_date: string;
      msgid: string;
      detail: { share_user: number };
    }>;
    is_delay: boolean;
  }> {
    try {
      return await this.postDatacube('getarticleshare', beginDate, endDate);
    } catch (error) {
      logger.error('Failed to get article share:', (error as any)?.message ?? String(error));
      throw error;
    }
  }

  /**
   * 获取发表内容概况总数据
   * 注意：日期范围最长 30 天，仅认证账号可调用
   */
  async getBizSummary(beginDate: string, endDate: string): Promise<{
    list: Array<{
      ref_date: string;
      detail: {
        read_user: number;
        read_user_source: Array<{ user_count: number; scene_desc: string }>;
        share_user: number;
        zaikan_user: number;
        like_user: number;
        comment_count: number;
        collection_user: number;
        redirect_ori_page_user: number;
        send_page_count: number;
      };
    }>;
    is_delay: boolean;
  }> {
    try {
      return await this.postDatacube('getbizsummary', beginDate, endDate);
    } catch (error) {
      logger.error('Failed to get biz summary:', (error as any)?.message ?? String(error));
      throw error;
    }
  }

  /**
   * 获取发表内容发表详细数据
   * 注意：日期范围仅支持查询 1 天，每篇内容仅统计发表日期起 30 天内数据
   */
  async getArticleTotalDetail(beginDate: string, endDate: string): Promise<{
    list: Array<{
      ref_date: string;
      msgid: string;
      publish_type: number;
      title: string;
      content_url: string;
      detail_list: Array<{
        stat_date: string;
        read_user: number;
        read_user_source: Array<{ user_count: number; scene_desc: string }>;
        share_user: number;
        zaikan_user: number;
        like_user: number;
        comment_count: number;
        collection_user: number;
        praise_money: number;
        read_subscribe_user: number;
        read_delivery_rate: number;
        read_finish_rate: number;
        read_avg_activetime: number;
        read_jump_position?: Array<{ position: number; rate: number }>;
      }>;
    }>;
    is_delay: boolean;
  }> {
    try {
      return await this.postDatacube('getarticletotaldetail', beginDate, endDate);
    } catch (error) {
      logger.error('Failed to get article total detail:', (error as any)?.message ?? String(error));
      throw error;
    }
  }

  // ==================== 商品卡片 API ====================

  /**
   * 获取商品卡片的 DOM 结构
   * 用于在文章（图文消息/图片消息）中插入视频号小店商品卡片
   * @param cardType 0大卡 1小卡 2文字链接 3条卡
   */
  async getProductCardInfo(productId: string, articleType: 'news' | 'newspic', cardType: number): Promise<{
    productKey?: string;
    DOM?: string;
  }> {
    try {
      const response = await this.httpClient.post('/channels/ec/service/product/getcardinfo', {
        product_id: productId,
        article_type: articleType,
        card_type: cardType,
      });

      if (response.data.errcode && response.data.errcode !== 0) {
        throw new Error(`Get product card info failed: ${response.data.errmsg} (${response.data.errcode})`);
      }

      return {
        productKey: response.data.product_key,
        DOM: response.data.DOM,
      };
    } catch (error) {
      logger.error('Failed to get product card info:', (error as any)?.message ?? String(error));
      throw error;
    }
  }

  // ==================== 自动回复 API ====================

  /**
   * 获取自动回复规则
   */
  async getCurrentAutoReplyInfo(): Promise<{
    isAddFriendReply: boolean;
    isAutoReply: boolean;
    addFriendReplyInfo: {
      type: string;
      content: string;
    };
    defaultMessageReplyInfoList: Array<{
      type: string;
      content: string;
    }>;
    keywordAutoreplyInfoList: Array<{
      keyword: string;
      matchMode: number;
      replyListInfo: Array<any>;
    }>;
  }> {
    try {
      const response = await this.httpClient.get('/cgi-bin/get_current_autoreply_info');

      if (response.data.errcode && response.data.errcode !== 0) {
        throw new Error(`Get auto reply info failed: ${response.data.errmsg} (${response.data.errcode})`);
      }

      // 微信返回的是完全不同名的 snake_case 结构，必须显式映射，
      // 否则工具层读到的每个字段都是 undefined
      const raw = response.data;
      const defaultReply = raw.message_default_autoreply_info;
      return {
        isAddFriendReply: !!raw.is_add_friend_reply_open,
        isAutoReply: !!raw.is_autoreply_open,
        addFriendReplyInfo: raw.add_friend_autoreply_info
          ? { type: raw.add_friend_autoreply_info.type, content: raw.add_friend_autoreply_info.content }
          : undefined,
        // 文档里默认回复是单个对象，不是 default_reply_list
        defaultMessageReplyInfoList: defaultReply
          ? [{ type: defaultReply.type, content: defaultReply.content }]
          : [],
        // 关键字在 keyword_list_info[] 里，match_mode 是 "contain"/"equal" 字符串
        keywordAutoreplyInfoList: (raw.keyword_autoreply_info?.list ?? []).map((k: any) => {
          const kw = k.keyword_list_info?.[0];
          return {
            keyword: kw?.content,
            matchMode: kw?.match_mode === 'equal' ? 'full' : kw?.match_mode === 'contain' ? 'partial' : kw?.match_mode,
            replyListInfo: (k.reply_list_info ?? []).map((r: any) => ({
              type: r.type,
              content: r.news_info ? r.news_info.list?.[0]?.title ?? '' : r.content,
            })),
          };
        }),
      } as any;
    } catch (error) {
      logger.error('Failed to get auto reply info:', (error as any)?.message ?? String(error));
      throw error;
    }
  }

  // ==================== 群发消息 API ====================

  /**
   * 根据标签进行群发
   */
  /**
   * 把工具层的消息载荷（camelCase）转换为微信要求的字段名（snake_case）。
   *
   * 群发 / 预览 / 客服消息三个接口共用同一套消息体结构，之前直接透传 camelCase
   * 导致 media_id、card_id 等字段全部未被微信识别，消息实际发不出去。
   */
  private buildMessagePayload(data: {
    msgtype: 'mpnews' | 'text' | 'voice' | 'image' | 'mpvideo' | 'wxcard' | 'video' | 'music' | 'news';
    text?: { content: string };
    image?: { mediaId: string };
    voice?: { mediaId: string };
    video?: { mediaId: string; thumbMediaId: string; title?: string; description?: string };
    music?: { title: string; description: string; musicurl: string; hqmusicurl: string; thumbMediaId?: string };
    news?: { articles: Array<any> };
    mpnews?: { mediaId: string };
    mpvideo?: { mediaId: string };
    wxcard?: { cardId: string };
  }): Record<string, unknown> {
    const body: Record<string, unknown> = { msgtype: data.msgtype };

    if (data.text) body.text = data.text;
    if (data.image) body.image = { media_id: data.image.mediaId };
    if (data.voice) body.voice = { media_id: data.voice.mediaId };
    if (data.video) {
      body.video = {
        media_id: data.video.mediaId,
        thumb_media_id: data.video.thumbMediaId,
        title: data.video.title,
        description: data.video.description,
      };
    }
    if (data.music) {
      body.music = {
        title: data.music.title,
        description: data.music.description,
        musicurl: data.music.musicurl,
        hqmusicurl: data.music.hqmusicurl,
        thumb_media_id: data.music.thumbMediaId,
      };
    }
    if (data.news) body.news = data.news;
    if (data.mpnews) body.mpnews = { media_id: data.mpnews.mediaId };
    if (data.mpvideo) body.mpvideo = { media_id: data.mpvideo.mediaId };
    if (data.wxcard) body.wxcard = { card_id: data.wxcard.cardId };

    return body;
  }

  async sendMassMessageByTag(data: {
    filter: { isToAll: boolean; tagId?: number };
    mpnews?: { mediaId: string };
    msgtype: 'mpnews' | 'text' | 'voice' | 'image' | 'mpvideo' | 'wxcard';
    text?: { content: string };
    voice?: { mediaId: string };
    image?: { mediaId: string };
    mpvideo?: { mediaId: string };
    wxcard?: { cardId: string };
    sendIgnoreReprint?: number;
  }): Promise<{ errcode: number; errmsg: string; msgId: number | null; msgDataId: number | null }> {
    try {
      const body: Record<string, unknown> = {
        filter: { is_to_all: data.filter.isToAll, tag_id: data.filter.tagId },
        ...this.buildMessagePayload(data),
      };
      // 群发的图片字段是 images.media_ids；image.media_id 只用于预览
      if (data.msgtype === 'image' && data.image) {
        body.images = { media_ids: [data.image.mediaId] };
        delete body.image;
      }
      if (data.sendIgnoreReprint !== undefined) body.send_ignore_reprint = data.sendIgnoreReprint;

      const response = await this.httpClient.post('/cgi-bin/message/mass/sendall', body);

      if (response.data.errcode && response.data.errcode !== 0) {
        throw new Error(`Send mass message failed: ${response.data.errmsg} (${response.data.errcode})`);
      }

      return {
        errcode: response.data.errcode ?? 0,
        errmsg: response.data.errmsg ?? 'ok',
        msgId: response.data.msg_id ?? null,
        msgDataId: response.data.msg_data_id ?? null,
      };
    } catch (error) {
      logger.error('Failed to send mass message:', (error as any)?.message ?? String(error));
      throw error;
    }
  }

  /**
   * 根据OpenID列表群发
   */
  async sendMassMessageByOpenId(data: {
    touser: string[];
    mpnews?: { mediaId: string };
    msgtype: 'mpnews' | 'text' | 'voice' | 'image' | 'mpvideo' | 'wxcard';
    text?: { content: string };
    voice?: { mediaId: string };
    image?: { mediaId: string };
    mpvideo?: { mediaId: string };
    wxcard?: { cardId: string };
    sendIgnoreReprint?: number;
  }): Promise<{ errcode: number; errmsg: string; msgId: number | null; msgDataId: number | null }> {
    try {
      const body: Record<string, unknown> = {
        touser: data.touser,
        ...this.buildMessagePayload(data),
      };
      // 群发的图片字段是 images.media_ids；image.media_id 只用于预览
      if (data.msgtype === 'image' && data.image) {
        body.images = { media_ids: [data.image.mediaId] };
        delete body.image;
      }
      if (data.sendIgnoreReprint !== undefined) body.send_ignore_reprint = data.sendIgnoreReprint;

      const response = await this.httpClient.post('/cgi-bin/message/mass/send', body);

      if (response.data.errcode && response.data.errcode !== 0) {
        throw new Error(`Send mass message by openid failed: ${response.data.errmsg} (${response.data.errcode})`);
      }

      return {
        errcode: response.data.errcode ?? 0,
        errmsg: response.data.errmsg ?? 'ok',
        msgId: response.data.msg_id ?? null,
        msgDataId: response.data.msg_data_id ?? null,
      };
    } catch (error) {
      logger.error('Failed to send mass message by openid:', (error as any)?.message ?? String(error));
      throw error;
    }
  }

  /**
   * 删除群发
   */
  async deleteMassMessage(msgId: number, articleIdx?: number): Promise<{ errcode: number; errmsg: string }> {
    try {
      const body: Record<string, unknown> = { msg_id: msgId };
      if (articleIdx !== undefined) body.article_idx = articleIdx;

      const response = await this.httpClient.post('/cgi-bin/message/mass/delete', body);

      if (response.data.errcode && response.data.errcode !== 0) {
        throw new Error(`Delete mass message failed: ${response.data.errmsg} (${response.data.errcode})`);
      }

      return response.data;
    } catch (error) {
      logger.error('Failed to delete mass message:', (error as any)?.message ?? String(error));
      throw error;
    }
  }

  /**
   * 预览接口
   */
  async previewMassMessage(data: {
    touser: string;
    mpnews?: { mediaId: string };
    msgtype: 'mpnews' | 'text' | 'voice' | 'image' | 'mpvideo' | 'wxcard';
    text?: { content: string };
    voice?: { mediaId: string };
    image?: { mediaId: string };
    mpvideo?: { mediaId: string };
    wxcard?: { cardId: string };
  }): Promise<{ errcode: number; errmsg: string }> {
    try {
      const body: Record<string, unknown> = {
        touser: data.touser,
        ...this.buildMessagePayload(data),
      };

      const response = await this.httpClient.post('/cgi-bin/message/mass/preview', body);

      if (response.data.errcode && response.data.errcode !== 0) {
        throw new Error(`Preview mass message failed: ${response.data.errmsg} (${response.data.errcode})`);
      }

      // 预览不返回 msg_id，只返回 errcode/errmsg
      return {
        errcode: response.data.errcode ?? 0,
        errmsg: response.data.errmsg ?? 'ok',
      };
    } catch (error) {
      logger.error('Failed to preview mass message:', (error as any)?.message ?? String(error));
      throw error;
    }
  }

  // ==================== 订阅通知 API ====================

  /**
   * 发送订阅通知
   */
  async sendSubscribeMessage(data: {
    touser: string;
    templateId: string;
    scene: string;
    title: string;
    content: { value: string; color?: string };
    url?: string;
    miniprogram?: { appId: string; pagePath: string };
  }): Promise<{ errcode: number; errmsg: string }> {
    try {
      const body: Record<string, unknown> = {
        touser: data.touser,
        template_id: data.templateId,
        scene: data.scene,
        title: data.title,
        data: { content: data.content },
      };
      if (data.url !== undefined) body.url = data.url;
      if (data.miniprogram) {
        body.miniprogram = {
          appid: data.miniprogram.appId,
          pagepath: data.miniprogram.pagePath,
        };
      }

      const response = await this.httpClient.post('/cgi-bin/message/template/subscribe', body);

      if (response.data.errcode && response.data.errcode !== 0) {
        throw new Error(`Send subscribe message failed: ${response.data.errmsg} (${response.data.errcode})`);
      }

      return {
        errcode: response.data.errcode ?? 0,
        errmsg: response.data.errmsg ?? 'ok',
      };
    } catch (error) {
      logger.error('Failed to send subscribe message:', (error as any)?.message ?? String(error));
      throw error;
    }
  }

  // ==================== 二维码管理 API ====================

  /**
   * 创建二维码 Ticket
   */
  async createQrCode(data: {
    expireSeconds?: number;
    actionName: 'QR_SCENE' | 'QR_STR_SCENE' | 'QR_LIMIT_SCENE' | 'QR_LIMIT_STR_SCENE';
    sceneId?: number;
    sceneStr?: string;
  }): Promise<{ ticket: string; expireSeconds?: number; url: string }> {
    try {
      const scene: Record<string, unknown> = {};
      if (data.sceneId !== undefined) scene.scene_id = data.sceneId;
      if (data.sceneStr !== undefined) scene.scene_str = data.sceneStr;

      const requestData: Record<string, unknown> = {
        action_name: data.actionName,
        action_info: { scene },
      };
      if (data.expireSeconds !== undefined) requestData.expire_seconds = data.expireSeconds;

      const response = await this.httpClient.post('/cgi-bin/qrcode/create', requestData);

      if (response.data.errcode && response.data.errcode !== 0) {
        throw new Error(`Create QR code failed: ${response.data.errmsg} (${response.data.errcode})`);
      }

      return {
        ticket: response.data.ticket,
        expireSeconds: response.data.expire_seconds,
        url: response.data.url,
      };
    } catch (error) {
      logger.error('Failed to create QR code:', (error as any)?.message ?? String(error));
      throw error;
    }
  }

  /**
   * 通过 Ticket 换取二维码图片 URL
   */
  getQrCodeUrl(ticket: string): string {
    return `https://mp.weixin.qq.com/cgi-bin/showqrcode?ticket=${encodeURIComponent(ticket)}`;
  }

  // ==================== 短链接 API ====================

  /**
   * 长信息转短 key
   * 注意：/cgi-bin/shorten/gen 返回的是 15 字节 base62 短 key（需用 fetchShorten 还原），
   * 不是可直接点击的短链接。长信息不超过 4KB，有效期最长 30 天。
   */
  async genShortKey(longData: string, expireSeconds = 2592000): Promise<{ short_key: string }> {
    try {
      const response = await this.httpClient.post('/cgi-bin/shorten/gen', {
        long_data: longData,
        expire_seconds: expireSeconds,
      });

      if (response.data.errcode && response.data.errcode !== 0) {
        throw new Error(`Generate short key failed: ${response.data.errmsg} (${response.data.errcode})`);
      }

      return { short_key: response.data.short_key };
    } catch (error) {
      logger.error('Failed to generate short key:', (error as any)?.message ?? String(error));
      throw error;
    }
  }

  /**
   * 短 key 还原长信息
   */
  async fetchShorten(shortKey: string): Promise<{
    long_data: string;
    create_time?: number;
    expire_seconds?: number;
  }> {
    try {
      const response = await this.httpClient.post('/cgi-bin/shorten/fetch', {
        short_key: shortKey,
      });

      if (response.data.errcode && response.data.errcode !== 0) {
        throw new Error(`Fetch short key failed: ${response.data.errmsg} (${response.data.errcode})`);
      }

      return {
        long_data: response.data.long_data,
        create_time: response.data.create_time,
        expire_seconds: response.data.expire_seconds,
      };
    } catch (error) {
      logger.error('Failed to fetch short key:', (error as any)?.message ?? String(error));
      throw error;
    }
  }

  // ==================== 评论管理 API ====================

  /**
   * 打开已群发文章评论
   */
  async openComment(msgDataId: number, index: number): Promise<{ errcode: number; errmsg: string }> {
    try {
      const response = await this.httpClient.post('/cgi-bin/comment/open', {
        msg_data_id: msgDataId,
        index,
      });

      if (response.data.errcode && response.data.errcode !== 0) {
        throw new Error(`Open comment failed: ${response.data.errmsg} (${response.data.errcode})`);
      }

      return response.data;
    } catch (error) {
      logger.error('Failed to open comment:', (error as any)?.message ?? String(error));
      throw error;
    }
  }

  /**
   * 关闭已群发文章评论
   */
  async closeComment(msgDataId: number, index: number): Promise<{ errcode: number; errmsg: string }> {
    try {
      const response = await this.httpClient.post('/cgi-bin/comment/close', {
        msg_data_id: msgDataId,
        index,
      });

      if (response.data.errcode && response.data.errcode !== 0) {
        throw new Error(`Close comment failed: ${response.data.errmsg} (${response.data.errcode})`);
      }

      return response.data;
    } catch (error) {
      logger.error('Failed to close comment:', (error as any)?.message ?? String(error));
      throw error;
    }
  }

  /**
   * 查看指定文章的评论列表
   */
  async getCommentList(msgDataId: number, index: number, begin: number, count: number, type: number): Promise<{
    total: number;
    comment: Array<{
      userCommentId: number;
      createTime: number;
      content: string;
      commentType: number;
      openid: string;
      reply?: {
        content: string;
        createTime: number;
      };
    }>;
  }> {
    try {
      const response = await this.httpClient.post('/cgi-bin/comment/list', {
        msg_data_id: msgDataId,
        index,
        begin,
        count,
        type,
      });

      if (response.data.errcode && response.data.errcode !== 0) {
        throw new Error(`Get comment list failed: ${response.data.errmsg} (${response.data.errcode})`);
      }

      return {
        total: response.data.total ?? 0,
        comment: (response.data.comment ?? []).map((c: any) => ({
          userCommentId: c.user_comment_id,
          createTime: c.create_time,
          content: c.content,
          commentType: c.comment_type,
          openid: c.openid ?? null,
          reply: c.reply
            ? { content: c.reply.content, createTime: c.reply.create_time }
            : undefined,
        })),
      };
    } catch (error) {
      logger.error('Failed to get comment list:', (error as any)?.message ?? String(error));
      throw error;
    }
  }

  /**
   * 标记为精选评论
   */
  async markElectComment(msgDataId: number, index: number, userCommentId: number): Promise<{ errcode: number; errmsg: string }> {
    try {
      const response = await this.httpClient.post('/cgi-bin/comment/markelect', {
        msg_data_id: msgDataId,
        index,
        user_comment_id: userCommentId,
      });

      if (response.data.errcode && response.data.errcode !== 0) {
        throw new Error(`Mark elect comment failed: ${response.data.errmsg} (${response.data.errcode})`);
      }

      return response.data;
    } catch (error) {
      logger.error('Failed to mark elect comment:', (error as any)?.message ?? String(error));
      throw error;
    }
  }

  /**
   * 取消精选评论
   */
  async unmarkElectComment(msgDataId: number, index: number, userCommentId: number): Promise<{ errcode: number; errmsg: string }> {
    try {
      const response = await this.httpClient.post('/cgi-bin/comment/unmarkelect', {
        msg_data_id: msgDataId,
        index,
        user_comment_id: userCommentId,
      });

      if (response.data.errcode && response.data.errcode !== 0) {
        throw new Error(`Unmark elect comment failed: ${response.data.errmsg} (${response.data.errcode})`);
      }

      return response.data;
    } catch (error) {
      logger.error('Failed to unmark elect comment:', (error as any)?.message ?? String(error));
      throw error;
    }
  }

  /**
   * 删除评论
   */
  async deleteComment(msgDataId: number, index: number, userCommentId: number): Promise<{ errcode: number; errmsg: string }> {
    try {
      const response = await this.httpClient.post('/cgi-bin/comment/delete', {
        msg_data_id: msgDataId,
        index,
        user_comment_id: userCommentId,
      });

      if (response.data.errcode && response.data.errcode !== 0) {
        throw new Error(`Delete comment failed: ${response.data.errmsg} (${response.data.errcode})`);
      }

      return response.data;
    } catch (error) {
      logger.error('Failed to delete comment:', (error as any)?.message ?? String(error));
      throw error;
    }
  }

  /**
   * 回复评论
   */
  async replyComment(msgDataId: number, index: number, userCommentId: number, content: string): Promise<{ errcode: number; errmsg: string }> {
    try {
      const response = await this.httpClient.post('/cgi-bin/comment/reply/add', {
        msg_data_id: msgDataId,
        index,
        user_comment_id: userCommentId,
        content,
      });

      if (response.data.errcode && response.data.errcode !== 0) {
        throw new Error(`Reply comment failed: ${response.data.errmsg} (${response.data.errcode})`);
      }

      return response.data;
    } catch (error) {
      logger.error('Failed to reply comment:', (error as any)?.message ?? String(error));
      throw error;
    }
  }

  /**
   * 删除评论回复
   */
  async deleteCommentReply(msgDataId: number, index: number, userCommentId: number): Promise<{ errcode: number; errmsg: string }> {
    try {
      const response = await this.httpClient.post('/cgi-bin/comment/reply/delete', {
        msg_data_id: msgDataId,
        index,
        user_comment_id: userCommentId,
      });

      if (response.data.errcode && response.data.errcode !== 0) {
        throw new Error(`Delete comment reply failed: ${response.data.errmsg} (${response.data.errcode})`);
      }

      return response.data;
    } catch (error) {
      logger.error('Failed to delete comment reply:', (error as any)?.message ?? String(error));
      throw error;
    }
  }

  // ==================== 黑名单管理 API ====================

  /**
   * 获取黑名单列表
   */
  async getBlackList(beginOpenId?: string): Promise<{
    total: number;
    count: number;
    data: { openid: string[] };
    next_openid: string;
  }> {
    try {
      const requestData: Record<string, unknown> = {};
      if (beginOpenId) requestData.begin_openid = beginOpenId;

      const response = await this.httpClient.post('/cgi-bin/tags/members/getblacklist', requestData);

      if (response.data.errcode && response.data.errcode !== 0) {
        throw new Error(`Get blacklist failed: ${response.data.errmsg} (${response.data.errcode})`);
      }

      return response.data;
    } catch (error) {
      logger.error('Failed to get blacklist:', (error as any)?.message ?? String(error));
      throw error;
    }
  }

  /**
   * 拉黑用户
   */
  async batchBlackList(openIdList: string[]): Promise<{ errcode: number; errmsg: string }> {
    try {
      const response = await this.httpClient.post('/cgi-bin/tags/members/batchblacklist', {
        openid_list: openIdList,
      });

      if (response.data.errcode && response.data.errcode !== 0) {
        throw new Error(`Batch blacklist failed: ${response.data.errmsg} (${response.data.errcode})`);
      }

      return response.data;
    } catch (error) {
      logger.error('Failed to batch blacklist:', (error as any)?.message ?? String(error));
      throw error;
    }
  }

  /**
   * 取消拉黑用户
   */
  async batchUnBlackList(openIdList: string[]): Promise<{ errcode: number; errmsg: string }> {
    try {
      const response = await this.httpClient.post('/cgi-bin/tags/members/batchunblacklist', {
        openid_list: openIdList,
      });

      if (response.data.errcode && response.data.errcode !== 0) {
        throw new Error(`Batch unblacklist failed: ${response.data.errmsg} (${response.data.errcode})`);
      }

      return response.data;
    } catch (error) {
      logger.error('Failed to batch unblacklist:', (error as any)?.message ?? String(error));
      throw error;
    }
  }

  // ==================== 客服账号管理 API ====================

  /**
   * 添加客服账号
   */
  async addKfAccount(kfAccount: string, nickname: string): Promise<{ errcode: number; errmsg: string }> {
    try {
      const response = await this.httpClient.post('/customservice/kfaccount/add', {
        kf_account: kfAccount,
        nickname,
      });

      if (response.data.errcode && response.data.errcode !== 0) {
        throw new Error(`Add kf account failed: ${response.data.errmsg} (${response.data.errcode})`);
      }

      return response.data;
    } catch (error) {
      logger.error('Failed to add kf account:', (error as any)?.message ?? String(error));
      throw error;
    }
  }

  /**
   * 修改客服账号
   */
  async updateKfAccount(kfAccount: string, nickname: string): Promise<{ errcode: number; errmsg: string }> {
    try {
      const response = await this.httpClient.post('/customservice/kfaccount/update', {
        kf_account: kfAccount,
        nickname,
      });

      if (response.data.errcode && response.data.errcode !== 0) {
        throw new Error(`Update kf account failed: ${response.data.errmsg} (${response.data.errcode})`);
      }

      return response.data;
    } catch (error) {
      logger.error('Failed to update kf account:', (error as any)?.message ?? String(error));
      throw error;
    }
  }

  /**
   * 删除客服账号
   */
  async deleteKfAccount(kfAccount: string): Promise<{ errcode: number; errmsg: string }> {
    try {
      const response = await this.httpClient.post('/customservice/kfaccount/del', {
        kf_account: kfAccount,
      });

      if (response.data.errcode && response.data.errcode !== 0) {
        throw new Error(`Delete kf account failed: ${response.data.errmsg} (${response.data.errcode})`);
      }

      return response.data;
    } catch (error) {
      logger.error('Failed to delete kf account:', (error as any)?.message ?? String(error));
      throw error;
    }
  }

  /**
   * 获取客服列表
   */
  async getKfList(): Promise<{
    kf_list: Array<{
      kf_account: string;
      kf_nick: string;
      kf_id: string;
      kf_headimgurl: string;
      kf_wx?: string;
      kf_openid?: string;
      invite_wx?: string;
      invite_expire_time?: number;
      invite_status?: number;
    }>;
  }> {
    try {
      const response = await this.httpClient.get('/cgi-bin/customservice/getkflist');

      if (response.data.errcode && response.data.errcode !== 0) {
        throw new Error(`Get kf list failed: ${response.data.errmsg} (${response.data.errcode})`);
      }

      return response.data;
    } catch (error) {
      logger.error('Failed to get kf list:', (error as any)?.message ?? String(error));
      throw error;
    }
  }

  // ==================== 账号管理 API ====================

  /**
   * 重置 API 调用次数
   */
  async clearQuota(): Promise<{ errcode: number; errmsg: string }> {
    try {
      const response = await this.httpClient.post('/cgi-bin/clear_quota', {
        appid: this.authManager.getAppId(),
      });

      if (response.data.errcode && response.data.errcode !== 0) {
        throw new Error(`Clear quota failed: ${response.data.errmsg} (${response.data.errcode})`);
      }

      return response.data;
    } catch (error) {
      logger.error('Failed to clear quota:', (error as any)?.message ?? String(error));
      throw error;
    }
  }

  /**
   * 查询 API 调用次数配额
   */
  async getApiQuota(cgiPath: string): Promise<{
    quota: {
      daily_limit: number;
      used: number;
      remain: number;
    };
    rate_limit?: { call_count: number; refresh_second: number };
  }> {
    try {
      const response = await this.httpClient.post('/cgi-bin/openapi/quota/get', {
        cgi_path: cgiPath,
      });

      if (response.data.errcode && response.data.errcode !== 0) {
        throw new Error(`Get API quota failed: ${response.data.errmsg} (${response.data.errcode})`);
      }

      return response.data;
    } catch (error) {
      logger.error('Failed to get API quota:', (error as any)?.message ?? String(error));
      throw error;
    }
  }

  /**
   * 重置指定接口的调用次数
   * 与 clearQuota 的重置全部不同，本接口只清空 cgiPath 对应接口的每日调用量
   */
  async clearApiQuota(cgiPath: string): Promise<{ errcode: number; errmsg: string }> {
    try {
      const response = await this.httpClient.post('/cgi-bin/openapi/quota/clear', {
        cgi_path: cgiPath,
      });

      if (response.data.errcode && response.data.errcode !== 0) {
        throw new Error(`Clear API quota failed: ${response.data.errmsg} (${response.data.errcode})`);
      }

      return response.data;
    } catch (error) {
      logger.error('Failed to clear API quota:', (error as any)?.message ?? String(error));
      throw error;
    }
  }

  /**
   * 查询 rid 详情
   * 用接口报错返回的 rid 定位问题根因
   */
  async getRidInfo(rid: string): Promise<{
    request: {
      invoke_time: number;
      cost_in_ms: number;
      request_url: string;
      request_body: string;
      response_body: string;
      client_ip?: string;
    };
  }> {
    try {
      const response = await this.httpClient.post('/cgi-bin/openapi/rid/get', { rid });

      if (response.data.errcode && response.data.errcode !== 0) {
        throw new Error(`Get rid info failed: ${response.data.errmsg} (${response.data.errcode})`);
      }

      return response.data;
    } catch (error) {
      logger.error('Failed to get rid info:', (error as any)?.message ?? String(error));
      throw error;
    }
  }

  /**
   * 获取微信 API 服务器 IP 地址
   * 用于配置开发者服务器出口白名单/排查连通性
   */
  async getApiDomainIp(): Promise<{ ip_list: string[] }> {
    try {
      const response = await this.httpClient.get('/cgi-bin/get_api_domain_ip');

      if (response.data.errcode && response.data.errcode !== 0) {
        throw new Error(`Get API domain ip failed: ${response.data.errmsg} (${response.data.errcode})`);
      }

      return response.data;
    } catch (error) {
      logger.error('Failed to get API domain ip:', (error as any)?.message ?? String(error));
      throw error;
    }
  }

  /**
   * 转换 openid
   * 账号迁移/主体变更后，用旧 AppID 的 openid 换新 AppID 的 openid
   */
  async changeOpenId(fromAppId: string, openIdList: string[]): Promise<{
    result_list: Array<{
      ori_openid: string;
      new_openid: string;
      err_msg?: string;
    }>;
  }> {
    try {
      const response = await this.httpClient.post('/cgi-bin/changeopenid', {
        from_appid: fromAppId,
        openid_list: openIdList,
      });

      if (response.data.errcode && response.data.errcode !== 0) {
        throw new Error(`Change openid failed: ${response.data.errmsg} (${response.data.errcode})`);
      }

      return response.data;
    } catch (error) {
      logger.error('Failed to change openid:', (error as any)?.message ?? String(error));
      throw error;
    }
  }


  // ==================== 通用调用（以下新增接口共用） ====================

  /**
   * 调用返回 JSON 的微信接口并统一处理 errcode。
   * 错误信息格式与既有方法一致：`<label> failed: <errmsg> (<errcode>)`。
   * 个别接口把 errcode 返回成字符串 "0"，因此按数值判断。
   */
  private async callJson<T = any>(
    method: 'get' | 'post',
    path: string,
    label: string,
    options: {
      data?: unknown;
      params?: Record<string, unknown>;
      headers?: Record<string, string>;
      skipAccessToken?: boolean;
    } = {},
  ): Promise<T> {
    try {
      const config = {
        params: options.params,
        headers: options.headers,
        ...(options.skipAccessToken ? { skipAccessToken: true } : {}),
      };
      const response = method === 'get'
        ? await this.httpClient.get(path, config)
        : await this.httpClient.post(path, options.data ?? {}, config);
      const data = response.data;

      if (data && typeof data === 'object' && data.errcode !== undefined && Number(data.errcode) !== 0) {
        throw new Error(`${label} failed: ${data.errmsg} (${data.errcode})`);
      }

      return data as T;
    } catch (error) {
      logger.error(`Failed to ${label}:`, (error as any)?.message ?? String(error));
      throw error;
    }
  }

  /**
   * 以 multipart/form-data 上传单个文件并解析 JSON 结果
   */
  private async postFile<T = any>(
    path: string,
    label: string,
    file: { field: string; data: Buffer; fileName: string; contentType?: string },
    options: { params?: Record<string, unknown>; fields?: Record<string, string> } = {},
  ): Promise<T> {
    const formData = new FormData();
    formData.append(file.field, file.data, {
      filename: file.fileName,
      ...(file.contentType ? { contentType: file.contentType } : {}),
    });
    for (const [key, value] of Object.entries(options.fields ?? {})) {
      formData.append(key, value);
    }
    return this.callJson<T>('post', path, label, {
      data: formData,
      params: options.params,
      headers: formData.getHeaders(),
    });
  }

  /**
   * 下载二进制素材。微信在出错或素材为视频时返回 JSON，其余情况返回文件流。
   */
  private async downloadBinary(path: string, label: string, params: Record<string, unknown>): Promise<
    | { kind: 'video'; videoUrl: string }
    | { kind: 'file'; contentType: string; fileName: string | null; data: Buffer }
  > {
    try {
      const response = await this.httpClient.get(path, { params, responseType: 'arraybuffer' });
      const headers = (response.headers ?? {}) as Record<string, string | undefined>;
      const contentType = String(headers['content-type'] ?? 'application/octet-stream');
      const buffer = Buffer.from(response.data);

      if (/json|text\/plain/i.test(contentType)) {
        const data = JSON.parse(buffer.toString('utf8'));
        if (data.errcode !== undefined && Number(data.errcode) !== 0) {
          throw new Error(`${label} failed: ${data.errmsg} (${data.errcode})`);
        }
        if (data.video_url) {
          return { kind: 'video', videoUrl: data.video_url };
        }
        throw new Error(`${label} failed: 微信返回了无法识别的 JSON 响应`);
      }

      const disposition = String(headers['content-disposition'] ?? '');
      const fileName = /filename="?([^";]+)"?/i.exec(disposition)?.[1] ?? null;
      return { kind: 'file', contentType, fileName, data: buffer };
    } catch (error) {
      logger.error(`Failed to ${label}:`, (error as any)?.message ?? String(error));
      throw error;
    }
  }

  // ==================== 基础接口 / openApi 管理（补充） ====================

  /**
   * 获取微信推送服务器 IP（微信向开发者服务器推送消息的来源地址）
   */
  async getCallbackIp(): Promise<{ ip_list: string[] }> {
    return this.callJson('get', '/cgi-bin/getcallbackip', 'get callback ip');
  }

  /**
   * 网络通信检测：检测微信服务器到开发者回调地址的 DNS 解析与连通性
   */
  async checkCallback(action: 'dns' | 'ping' | 'all', checkOperator: 'CHINANET' | 'UNICOM' | 'CAP' | 'DEFAULT'): Promise<{
    dns?: Array<{ ip: string; real_operator: string }>;
    ping?: Array<{ ip: string; from_operator: string; package_loss: string; time?: string }>;
  }> {
    return this.callJson('post', '/cgi-bin/callback/check', 'check callback', {
      data: { action, check_operator: checkOperator },
    });
  }

  /**
   * 使用 AppSecret 重置全部接口的每日调用次数（不依赖 access_token，access_token 失效时也可用）
   * 与 clearQuota 共用每月 10 次的清零机会
   */
  async clearQuotaByAppSecret(): Promise<{ errcode: number; errmsg: string }> {
    return this.callJson('post', '/cgi-bin/clear_quota/v2', 'clear quota by appsecret', {
      params: {
        appid: this.authManager.getAppId(),
        appsecret: this.authManager.getAppSecret(),
      },
      skipAccessToken: true,
    });
  }

  /**
   * 获取 JS-SDK / 卡券的临时票据（api_ticket）
   */
  async getTicket(type: 'jsapi' | 'wx_card'): Promise<{ ticket: string; expires_in: number }> {
    return this.callJson('get', '/cgi-bin/ticket/getticket', 'get ticket', { params: { type } });
  }

  // ==================== 草稿 / 发布（补充） ====================

  /**
   * 查询草稿箱开关状态（checkonly=1，不改变状态）。官方已标注该接口废弃
   */
  async getDraftSwitchStatus(): Promise<{ is_open: number }> {
    return this.callJson('post', '/cgi-bin/draft/switch', 'get draft switch status', { params: { checkonly: 1 } });
  }

  /**
   * 开启草稿箱。开启后不可关闭。官方已标注该接口废弃
   */
  async openDraftSwitch(): Promise<{ is_open: number }> {
    return this.callJson('post', '/cgi-bin/draft/switch', 'open draft switch');
  }

  /**
   * 获取已发布图文信息
   */
  async getPublishedArticle(articleId: string): Promise<{
    news_item: Array<{
      title: string;
      author?: string;
      digest?: string;
      content?: string;
      content_source_url?: string;
      thumb_media_id?: string;
      thumb_url?: string;
      need_open_comment?: number;
      only_fans_can_comment?: number;
      url?: string;
      is_deleted?: boolean;
    }>;
  }> {
    return this.callJson('post', '/cgi-bin/freepublish/getarticle', 'get published article', {
      data: { article_id: articleId },
    });
  }

  // ==================== 素材（补充） ====================

  /**
   * 下载临时素材。视频素材返回 video_url，其余返回文件内容
   */
  async downloadTempMedia(mediaId: string) {
    return this.downloadBinary('/cgi-bin/media/get', 'download temp media', { media_id: mediaId });
  }

  /**
   * 下载 JSSDK uploadVoice 上传的高清语音素材（speex 格式，16K 采样率）
   */
  async downloadHdVoice(mediaId: string) {
    return this.downloadBinary('/cgi-bin/media/get/jssdk', 'download hd voice', { media_id: mediaId });
  }

  /**
   * 上传群发用的图文消息素材（官方已建议改用草稿箱）
   */
  async uploadNewsForMass(articles: Array<{
    title: string;
    thumb_media_id: string;
    content: string;
    author?: string;
    content_source_url?: string;
    digest?: string;
    show_cover_pic?: number;
    need_open_comment?: number;
    only_fans_can_comment?: number;
  }>): Promise<{ type: string; media_id: string; created_at: number | string }> {
    return this.callJson('post', '/cgi-bin/media/uploadnews', 'upload news for mass', { data: { articles } });
  }

  // ==================== 菜单 / 用户（补充） ====================

  /**
   * 测试个性化菜单匹配结果
   * @param userId 粉丝的 OpenID 或微信号
   */
  async tryMatchMenu(userId: string): Promise<{ button: Array<Record<string, unknown>> }> {
    return this.callJson('post', '/cgi-bin/menu/trymatch', 'try match menu', { data: { user_id: userId } });
  }

  /**
   * 获取用户身上的标签列表
   */
  async getUserTagIds(openId: string): Promise<{ tagid_list: number[] }> {
    return this.callJson('post', '/cgi-bin/tags/getidlist', 'get user tag ids', { data: { openid: openId } });
  }

  // ==================== 客服（补充） ====================

  /**
   * 下发或取消客服输入状态
   */
  async sendTyping(openId: string, command: 'Typing' | 'CancelTyping'): Promise<{ errcode: number; errmsg: string }> {
    return this.callJson('post', '/cgi-bin/message/custom/typing', 'send typing', {
      data: { touser: openId, command },
    });
  }

  /**
   * 获取在线客服列表
   */
  async getOnlineKfList(): Promise<{
    kf_online_list: Array<{
      kf_account: string;
      status: number;
      kf_id: number | string;
      accepted_case: number;
      kf_openid?: string;
    }>;
  }> {
    return this.callJson('get', '/cgi-bin/customservice/getonlinekflist', 'get online kf list');
  }

  /**
   * 邀请个人微信号绑定客服账号
   */
  async inviteKfWorker(kfAccount: string, inviteWx: string): Promise<{ errcode: number; errmsg: string }> {
    return this.callJson('post', '/customservice/kfaccount/inviteworker', 'invite kf worker', {
      data: { kf_account: kfAccount, invite_wx: inviteWx },
    });
  }

  /**
   * 设置客服头像（jpg，建议 640*640）
   */
  async uploadKfHeadImg(kfAccount: string, image: Buffer, fileName: string): Promise<{ errcode: number; errmsg: string }> {
    return this.postFile('/customservice/kfaccount/uploadheadimg', 'upload kf head img',
      { field: 'media', data: image, fileName },
      { params: { kf_account: kfAccount } });
  }

  /**
   * 创建客服会话
   */
  async createKfSession(kfAccount: string, openId: string): Promise<{ errcode: number; errmsg: string }> {
    return this.callJson('post', '/customservice/kfsession/create', 'create kf session', {
      data: { kf_account: kfAccount, openid: openId },
    });
  }

  /**
   * 关闭客服会话
   */
  async closeKfSession(kfAccount: string, openId: string): Promise<{ errcode: number; errmsg: string }> {
    return this.callJson('post', '/customservice/kfsession/close', 'close kf session', {
      data: { kf_account: kfAccount, openid: openId },
    });
  }

  /**
   * 获取客户当前的会话状态
   */
  async getKfSession(openId: string): Promise<{ createtime?: number; kf_account?: string }> {
    return this.callJson('get', '/customservice/kfsession/getsession', 'get kf session', { params: { openid: openId } });
  }

  /**
   * 获取指定客服的会话列表
   */
  async getKfSessionList(kfAccount: string): Promise<{ sessionlist: Array<{ createtime: number; openid: string }> }> {
    return this.callJson('get', '/customservice/kfsession/getsessionlist', 'get kf session list', {
      params: { kf_account: kfAccount },
    });
  }

  /**
   * 获取未接入会话列表
   */
  async getKfWaitCase(): Promise<{ count: number; waitcaselist: Array<{ latest_time: number; openid: string }> }> {
    return this.callJson('get', '/customservice/kfsession/getwaitcase', 'get kf wait case');
  }

  // ==================== 群发（补充） ====================

  /**
   * 查询群发消息发送状态
   */
  async getMassStatus(msgId: string): Promise<{ msg_id: string | number; msg_status: string }> {
    return this.callJson('post', '/cgi-bin/message/mass/get', 'get mass status', { data: { msg_id: msgId } });
  }

  /**
   * 获取群发速度
   */
  async getMassSpeed(): Promise<{ speed: number; realspeed: number }> {
    return this.callJson('post', '/cgi-bin/message/mass/speed/get', 'get mass speed');
  }

  /**
   * 设置群发速度（0=80w/分钟，1=60w，2=45w，3=30w，4=10w）
   */
  async setMassSpeed(speed: number): Promise<{ errcode: number; errmsg: string }> {
    return this.callJson('post', '/cgi-bin/message/mass/speed/set', 'set mass speed', { data: { speed } });
  }

  // ==================== 数据统计（补充） ====================

  /** 获取消息发送分时数据（跨度 1 天） */
  async getUpstreamMsgHour(beginDate: string, endDate: string) {
    return this.postDatacube('getupstreammsghour', beginDate, endDate);
  }

  /** 获取消息发送周数据 */
  async getUpstreamMsgWeek(beginDate: string, endDate: string) {
    return this.postDatacube('getupstreammsgweek', beginDate, endDate);
  }

  /** 获取消息发送月数据 */
  async getUpstreamMsgMonth(beginDate: string, endDate: string) {
    return this.postDatacube('getupstreammsgmonth', beginDate, endDate);
  }

  /** 获取消息发送分布数据（跨度最多 15 天） */
  async getUpstreamMsgDist(beginDate: string, endDate: string) {
    return this.postDatacube('getupstreammsgdist', beginDate, endDate);
  }

  /** 获取消息发送分布周数据 */
  async getUpstreamMsgDistWeek(beginDate: string, endDate: string) {
    return this.postDatacube('getupstreammsgdistweek', beginDate, endDate);
  }

  /** 获取消息发送分布月数据 */
  async getUpstreamMsgDistMonth(beginDate: string, endDate: string) {
    return this.postDatacube('getupstreammsgdistmonth', beginDate, endDate);
  }

  /** 获取图文阅读分时数据（跨度 1 天） */
  async getUserReadHour(beginDate: string, endDate: string) {
    return this.postDatacube('getuserreadhour', beginDate, endDate);
  }

  /** 获取图文转发分时数据（跨度 1 天） */
  async getUserShareHour(beginDate: string, endDate: string) {
    return this.postDatacube('getusersharehour', beginDate, endDate);
  }

  // ==================== 智能接口：AI 开放接口 ====================

  /**
   * 微信翻译（源内容 utf8，最大 600Byte；请求体为纯文本）
   */
  async translateContent(content: string, from: 'zh_CN' | 'en_US', to: 'zh_CN' | 'en_US'): Promise<{
    from_content: string;
    to_content: string;
  }> {
    return this.callJson('post', '/cgi-bin/media/voice/translatecontent', 'translate content', {
      data: content,
      params: { lfrom: from, lto: to },
      headers: { 'Content-Type': 'text/plain; charset=utf-8' },
    });
  }

  /**
   * 上传语音文件做语音识别（仅支持 mp3，16k，单声道，最大 1M）
   */
  async addVoiceForRecognition(voiceId: string, voice: Buffer, fileName: string, lang?: 'zh_CN' | 'en_US'): Promise<{
    errcode: number | string;
    errmsg: string;
  }> {
    return this.postFile('/cgi-bin/media/voice/addvoicetorecofortext', 'add voice for recognition',
      { field: 'media', data: voice, fileName },
      { params: { format: 'mp3', voice_id: voiceId, ...(lang ? { lang } : {}) } });
  }

  /**
   * 获取语音识别结果（上传后需等待片刻，建议 10 秒内查询）
   */
  async queryVoiceRecognition(voiceId: string, lang?: 'zh_CN' | 'en_US'): Promise<{ result: string }> {
    return this.callJson('post', '/cgi-bin/media/voice/queryrecoresultfortext', 'query voice recognition', {
      params: { voice_id: voiceId, ...(lang ? { lang } : {}) },
    });
  }

  // ==================== 智能接口：OCR 与图像处理 ====================

  /**
   * 调用 OCR / 图像处理接口。图片来源二选一：imgUrl（公网可访问的图片地址）或 image（文件内容）
   * @param path 如 /cv/ocr/idcard、/cv/img/aicrop
   * @param extraFields 额外的 form 字段（如 aicrop 的 ratios）；以 imgUrl 调用时作为查询参数传递
   */
  async callVision<T = any>(
    path: string,
    source: { imgUrl?: string; image?: { data: Buffer; fileName: string } },
    extraFields: Record<string, string> = {},
  ): Promise<T> {
    const label = `call ${path}`;
    if (source.image) {
      return this.postFile<T>(path, label,
        { field: 'img', data: source.image.data, fileName: source.image.fileName },
        { fields: extraFields });
    }
    if (!source.imgUrl) {
      throw new Error('图片来源缺失：需要提供 imgUrl 或图片文件');
    }
    return this.callJson<T>('post', path, label, { params: { img_url: source.imgUrl, ...extraFields } });
  }

  // ==================== 微信门店（门店小程序） ====================

  /** 拉取门店小程序类目 */
  async getMerchantCategory(): Promise<{ data: { all_category_info: { categories: Array<Record<string, unknown>> } } }> {
    return this.callJson('get', '/wxa/get_merchant_category', 'get merchant category');
  }

  /** 创建门店小程序（提交审核） */
  async applyMerchant(body: Record<string, unknown>): Promise<{ errcode: number; errmsg: string }> {
    return this.callJson('post', '/wxa/apply_merchant', 'apply merchant', { data: body });
  }

  /** 获取门店小程序审核结果 */
  async getMerchantAuditInfo(auditId: number): Promise<{ data: { audit_id: number; status: number; reason: string | number } }> {
    return this.callJson('get', '/wxa/get_merchant_audit_info', 'get merchant audit info', { params: { audit_id: auditId } });
  }

  /** 修改门店小程序信息（头像、简介） */
  async modifyMerchant(headimgMediaId: string, intro: string): Promise<{ errcode: number; errmsg: string }> {
    return this.callJson('post', '/wxa/modify_merchant', 'modify merchant', {
      data: { headimg_mediaid: headimgMediaId, intro },
    });
  }

  /**
   * 获取省市区信息。该接口不用 errcode，而以 status 非 0 表示失败
   */
  async getDistrict(): Promise<{ status: number; message: string; data_version: string; result: Array<Array<Record<string, unknown>>> }> {
    const data = await this.callJson('get', '/wxa/get_district', 'get district');
    if (data && typeof data === 'object' && 'status' in data && Number(data.status) !== 0) {
      throw new Error(`get district failed: ${data.message} (${data.status})`);
    }
    return data;
  }

  /** 搜索门店地图信息 */
  async searchMapPoi(districtId: number, keyword: string): Promise<{ data: { item: Array<Record<string, unknown>> } }> {
    return this.callJson('post', '/wxa/search_map_poi', 'search map poi', {
      data: { districtid: districtId, keyword },
    });
  }

  /** 在腾讯地图中创建门店 */
  async createMapPoi(body: Record<string, unknown>): Promise<{ data: { base_id: number; rich_id: number } }> {
    return this.callJson('post', '/wxa/create_map_poi', 'create map poi', { data: body });
  }

  /** 新增门店 */
  async addStore(body: Record<string, unknown>): Promise<{ data: { audit_id: number } }> {
    return this.callJson('post', '/wxa/add_store', 'add store', { data: body });
  }

  /** 获取门店详情 */
  async getStoreInfo(poiId: string): Promise<{ business?: Record<string, unknown> }> {
    return this.callJson('post', '/wxa/get_store_info', 'get store info', { data: { poi_id: poiId } });
  }

  /** 获取门店列表 */
  async getStoreList(offset: number, limit: number): Promise<{
    business_list: Array<Record<string, unknown>>;
    total_count: number;
  }> {
    return this.callJson('post', '/wxa/get_store_list', 'get store list', { data: { offset, limit } });
  }

  /** 更新门店信息 */
  async updateStore(body: Record<string, unknown>): Promise<{ data: { has_audit_id: number; audit_id: number } }> {
    return this.callJson('post', '/wxa/update_store', 'update store', { data: body });
  }

  /** 删除门店 */
  async deleteStore(poiId: string): Promise<{ errcode: number; errmsg: string }> {
    return this.callJson('post', '/wxa/del_store', 'delete store', { data: { poi_id: poiId } });
  }

  // ==================== 微信就医助手 ====================

  /**
   * 下发就医助手消息（需先在公众平台申请开通就医助手能力）
   */
  async sendChannelMsg(body: Record<string, unknown>): Promise<{ errcode: number; errmsg: string }> {
    return this.callJson('post', '/cityservice/sendchannelmsg', 'send channel msg', { data: body });
  }
}
