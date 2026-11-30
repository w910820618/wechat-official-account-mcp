import { z } from 'zod';
import { McpTool, WechatApiClient, WechatToolResult } from '../types.js';
import { jsonResult, camelizeKeys } from '../json-result.js';

const STORE_ACTIONS = [
  'get_merchant_category',
  'apply_merchant',
  'get_merchant_audit_info',
  'modify_merchant',
  'get_district',
  'search_map_poi',
  'create_map_poi',
  'add_store',
  'get_store_info',
  'get_store_list',
  'update_store',
  'del_store',
] as const;

const str = (msg: string) => z.string().min(1, msg);

const storeToolSchema = z.object({
  action: z.enum(STORE_ACTIONS),
  // 门店小程序
  firstCatId: z.number().int().positive().optional(),
  secondCatId: z.number().int().positive().optional(),
  headimgMediaId: str('headimgMediaId 不能为空').optional(),
  nickname: str('nickname 不能为空').optional(),
  intro: str('intro 不能为空').optional(),
  qualificationList: str('qualificationList 不能为空').optional(),
  orgCode: z.string().optional(),
  otherFiles: z.string().optional(),
  auditId: z.number().int().positive().optional(),
  // 地图 / 门店
  districtId: z.union([z.number().int().positive(), z.string().regex(/^\d+$/)]).optional(),
  keyword: str('keyword 不能为空').optional(),
  poiId: str('poiId 不能为空').optional(),
  mapPoi: z.object({
    name: str('name 不能为空'),
    longitude: str('longitude 不能为空'),
    latitude: str('latitude 不能为空'),
    province: str('province 不能为空'),
    city: str('city 不能为空'),
    district: str('district 不能为空'),
    address: str('address 不能为空'),
    category: str('category 不能为空'),
    telephone: str('telephone 不能为空'),
    photo: str('photo 不能为空'),
    license: str('license 不能为空'),
    introduct: str('introduct 不能为空'),
  }).optional(),
  mapPoiId: str('mapPoiId 不能为空').optional(),
  picList: str('picList 不能为空').optional(),
  contractPhone: str('contractPhone 不能为空').optional(),
  hour: str('hour 不能为空').optional(),
  credential: str('credential 不能为空').optional(),
  companyName: z.string().optional(),
  cardId: z.string().optional(),
  storeQualificationList: z.array(z.string()).optional(),
  offset: z.number().int().min(0).optional(),
  limit: z.number().int().min(1).max(50).optional(),
});

type StoreArgs = z.infer<typeof storeToolSchema>;

/** 校验指定 action 的必填参数，缺失时一次性列出全部缺项 */
function requireArgs<K extends keyof StoreArgs>(args: StoreArgs, keys: K[]): void {
  const missing = keys.filter((k) => args[k] === undefined || args[k] === '');
  if (missing.length) {
    throw new Error(`${args.action} 操作缺少参数：${missing.join(', ')}`);
  }
}

/**
 * 微信门店（门店小程序）
 *
 * 流程：get_merchant_category → apply_merchant（创建门店小程序）→ get_merchant_audit_info；
 * 门店：get_district → search_map_poi（或 create_map_poi）→ add_store → get_store_info / get_store_list。
 */
export const storeMcpTool: McpTool = {
  name: 'wechat_store',
  description:
    '微信门店（门店小程序）管理 - 拉取类目、创建/修改门店小程序并查询审核结果，查询省市区与地图门店信息，' +
    '在地图中创建门店，新增/查询/更新/删除门店。',
  inputSchema: {
    action: z.enum(STORE_ACTIONS).describe(
      '操作类型：get_merchant_category(拉取门店小程序类目), apply_merchant(创建门店小程序), ' +
      'get_merchant_audit_info(查询门店小程序审核结果), modify_merchant(修改门店小程序头像/简介), ' +
      'get_district(获取省市区信息), search_map_poi(搜索地图门店), create_map_poi(在腾讯地图中创建门店), ' +
      'add_store(新增门店), get_store_info(门店详情), get_store_list(门店列表), update_store(更新门店), del_store(删除门店)'
    ),
    firstCatId: z.number().int().optional().describe('一级类目 ID（apply_merchant 时必需，取自 get_merchant_category）'),
    secondCatId: z.number().int().optional().describe('二级类目 ID（apply_merchant 时必需）'),
    headimgMediaId: z.string().optional().describe('头像临时素材 mediaId（apply_merchant、modify_merchant 时必需）'),
    nickname: z.string().optional().describe('门店小程序名称（apply_merchant 时必需）'),
    intro: z.string().optional().describe('门店小程序简介（apply_merchant、modify_merchant 时必需）'),
    qualificationList: z.string().optional().describe('类目相关证件的临时素材 mediaId，多个用 | 分隔（apply_merchant 时必需）'),
    orgCode: z.string().optional().describe('组织机构代码（apply_merchant 可选）'),
    otherFiles: z.string().optional().describe('其他证明材料的临时素材 mediaId（apply_merchant 可选）'),
    auditId: z.number().int().optional().describe('审核单 ID（get_merchant_audit_info 时必需）'),
    districtId: z.union([z.number().int(), z.string()]).optional()
      .describe('地区 ID（search_map_poi、create_map_poi 时必需，取自 get_district）'),
    keyword: z.string().optional().describe('搜索关键词（search_map_poi 时必需）'),
    poiId: z.string().optional().describe('门店 ID（get_store_info、update_store、del_store 时必需；add_store、create_map_poi 可选）'),
    mapPoi: z.object({
      name: z.string(), longitude: z.string(), latitude: z.string(), province: z.string(), city: z.string(),
      district: z.string(), address: z.string(), category: z.string(), telephone: z.string(),
      photo: z.string(), license: z.string(), introduct: z.string(),
    }).optional().describe(
      '地图门店信息（create_map_poi 时必需）：name 名称, longitude/latitude 经纬度, province/city/district 省市区, ' +
      'address 详细地址, category 类目（如 "美食:中餐厅"）, telephone 电话, photo 门店图片 URL, ' +
      'license 营业执照图片 URL, introduct 门店介绍'
    ),
    mapPoiId: z.string().optional().describe('地图门店 ID（add_store 时必需，取自 search_map_poi 的 sosomap_poi_uid 或 create_map_poi）'),
    picList: z.string().optional().describe('门店图片，JSON 字符串，如 {"list":["url1"]}（add_store、update_store 时必需）'),
    contractPhone: z.string().optional().describe('联系电话（add_store、update_store 时必需）'),
    hour: z.string().optional().describe('营业时间，如 "10:00-21:00"（add_store、update_store 时必需）'),
    credential: z.string().optional().describe('经营资质证件号（add_store 时必需）'),
    companyName: z.string().optional().describe('主体名称（add_store 可选，资质与账号主体不一致时填写）'),
    cardId: z.string().optional().describe('卡券 ID（add_store、update_store 时可传空字符串）'),
    storeQualificationList: z.array(z.string()).optional().describe('证明材料的临时素材 mediaId 列表（add_store 可选）'),
    offset: z.number().int().min(0).optional().describe('偏移量（get_store_list，默认 0）'),
    limit: z.number().int().min(1).max(50).optional().describe('数量（get_store_list，默认 20，最大 50）'),
  },
  handler: async (params: unknown, apiClient: WechatApiClient): Promise<WechatToolResult> => {
    const args = storeToolSchema.parse(params);

    switch (args.action) {
      case 'get_merchant_category': {
        const result = await apiClient.getMerchantCategory();
        const categories = result.data?.all_category_info?.categories ?? [];
        return jsonResult({
          action: 'get_merchant_category',
          count: categories.length,
          categories: camelizeKeys(categories),
        });
      }

      case 'apply_merchant': {
        requireArgs(args, ['firstCatId', 'secondCatId', 'headimgMediaId', 'nickname', 'intro', 'qualificationList']);
        await apiClient.applyMerchant({
          first_catid: args.firstCatId,
          second_catid: args.secondCatId,
          headimg_mediaid: args.headimgMediaId,
          nickname: args.nickname,
          intro: args.intro,
          qualification_list: args.qualificationList,
          ...(args.orgCode ? { org_code: args.orgCode } : {}),
          ...(args.otherFiles ? { other_files: args.otherFiles } : {}),
        });
        return jsonResult({
          action: 'apply_merchant',
          nickname: args.nickname!,
          submitted: true,
          next: '审核结果会通过事件推送；也可用 get_merchant_audit_info 查询',
        });
      }

      case 'get_merchant_audit_info': {
        requireArgs(args, ['auditId']);
        const result = await apiClient.getMerchantAuditInfo(args.auditId!);
        return jsonResult({
          action: 'get_merchant_audit_info',
          auditId: result.data?.audit_id ?? args.auditId!,
          // 0：未提交审核，1：审核成功，2：审核中，3：审核失败，4：管理员拒绝
          status: result.data?.status ?? null,
          reason: result.data?.reason || null,
        });
      }

      case 'modify_merchant': {
        requireArgs(args, ['headimgMediaId', 'intro']);
        await apiClient.modifyMerchant(args.headimgMediaId!, args.intro!);
        return jsonResult({
          action: 'modify_merchant',
          headimgMediaId: args.headimgMediaId!,
          intro: args.intro!,
        });
      }

      case 'get_district': {
        const result = await apiClient.getDistrict();
        // result 为 [省, 市, 区] 三级数组
        const levels = result.result ?? [];
        return jsonResult({
          action: 'get_district',
          dataVersion: result.data_version ?? null,
          provinceCount: levels[0]?.length ?? 0,
          cityCount: levels[1]?.length ?? 0,
          districtCount: levels[2]?.length ?? 0,
          levels: camelizeKeys(levels),
        });
      }

      case 'search_map_poi': {
        requireArgs(args, ['districtId', 'keyword']);
        const result = await apiClient.searchMapPoi(Number(args.districtId), args.keyword!);
        const items = result.data?.item ?? [];
        return jsonResult({
          action: 'search_map_poi',
          districtId: Number(args.districtId),
          keyword: args.keyword!,
          count: items.length,
          items: camelizeKeys(items),
        });
      }

      case 'create_map_poi': {
        requireArgs(args, ['mapPoi', 'districtId']);
        const result = await apiClient.createMapPoi({
          ...args.mapPoi!,
          districtid: String(args.districtId),
          poi_id: args.poiId ?? '',
        });
        return jsonResult({
          action: 'create_map_poi',
          name: args.mapPoi!.name,
          baseId: result.data?.base_id ?? null,
          richId: result.data?.rich_id ?? null,
        });
      }

      case 'add_store': {
        requireArgs(args, ['mapPoiId', 'picList', 'contractPhone', 'hour', 'credential']);
        const result = await apiClient.addStore({
          map_poi_id: args.mapPoiId,
          pic_list: args.picList,
          contract_phone: args.contractPhone,
          hour: args.hour,
          credential: args.credential,
          card_id: args.cardId ?? '',
          ...(args.companyName ? { company_name: args.companyName } : {}),
          ...(args.storeQualificationList ? { qualification_list: args.storeQualificationList } : {}),
          ...(args.poiId ? { poi_id: args.poiId } : {}),
        });
        return jsonResult({
          action: 'add_store',
          mapPoiId: args.mapPoiId!,
          auditId: result.data?.audit_id ?? null,
        });
      }

      case 'get_store_info': {
        requireArgs(args, ['poiId']);
        const result = await apiClient.getStoreInfo(args.poiId!);
        return jsonResult({
          action: 'get_store_info',
          poiId: args.poiId!,
          business: camelizeKeys(result.business ?? null),
        });
      }

      case 'get_store_list': {
        const offset = args.offset ?? 0;
        const limit = args.limit ?? 20;
        const result = await apiClient.getStoreList(offset, limit);
        const stores = result.business_list ?? [];
        const total = result.total_count ?? null;
        return jsonResult({
          action: 'get_store_list',
          offset,
          count: stores.length,
          total,
          truncated: typeof total === 'number' ? total > offset + stores.length : false,
          stores: camelizeKeys(stores),
        });
      }

      case 'update_store': {
        requireArgs(args, ['poiId', 'picList', 'contractPhone', 'hour']);
        const result = await apiClient.updateStore({
          poi_id: args.poiId,
          pic_list: args.picList,
          contract_phone: args.contractPhone,
          hour: args.hour,
          card_id: args.cardId ?? '',
        });
        return jsonResult({
          action: 'update_store',
          poiId: args.poiId!,
          // has_audit_id=1 表示本次修改需要审核，audit_id 为审核单
          needsAudit: result.data?.has_audit_id === 1,
          auditId: result.data?.audit_id ?? null,
        });
      }

      case 'del_store': {
        requireArgs(args, ['poiId']);
        await apiClient.deleteStore(args.poiId!);
        return jsonResult({
          action: 'del_store',
          poiId: args.poiId!,
          deleted: true,
        });
      }

      default:
        throw new Error(`不支持的操作: ${args.action}`);
    }
  },
};
