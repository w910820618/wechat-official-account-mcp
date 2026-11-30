# 微信公众号 MCP 服务

为 AI 应用（Claude Desktop、Cursor 等）提供微信公众号 API 集成的 MCP 服务。

**当前版本**: `v2.2.1` · [更新日志](./CHANGELOG.md) · [开发者指南](./CLAUDE.md)

- **运行时**: Node.js 20.17+
- **协议**: MCP (Model Context Protocol) · **存储**: SQLite · **语言**: TypeScript

---

## 快速开始

```bash
WECHAT_APP_ID=<your_app_id> WECHAT_APP_SECRET=<your_app_secret> npx wechat-official-account-mcp mcp
```

接入 Claude Desktop，在 `claude_desktop_config.json` 中添加：

```json
{
  "mcpServers": {
    "wechat-official-account": {
      "command": "npx",
      "args": ["wechat-official-account-mcp", "mcp"],
      "env": {
        "WECHAT_APP_ID": "<your_app_id>",
        "WECHAT_APP_SECRET": "<your_app_secret>"
      }
    }
  }
}
```

> 推荐用环境变量而非 `-a/-s` 参数传 AppSecret，避免密钥出现在进程命令行里。

凭据会存入 `./data/wechat-mcp.db`，其中 `app_secret` 等敏感字段默认 AES 加密（密钥未指定时自动生成于 `./data/.secret-key`，权限 600）。

---

## 工具

对外暴露 **14 个工具**，按「读写分离」组织：只读与写入操作位于不同工具，便于客户端对写入操作做权限控制。所有工具返回 JSON。

| 类别 | 工具 |
| --- | --- |
| 内容 | `wechat_content_read` / `wechat_content_write` — 草稿与发布 |
| 素材 | `wechat_media_read` / `wechat_media_write` — 永久/临时素材、图文内图片 |
| 用户 | `wechat_audience_read` / `wechat_audience_write` — 粉丝、标签、黑名单 |
| 互动 | `wechat_engagement_read` / `wechat_engagement_write` — 文章评论 |
| 消息 | `wechat_messaging_read` / `wechat_messaging_write` — 模板/客服/订阅/群发 |
| 数据 | `wechat_statistics` — 发表内容、消息、接口统计（只读） |
| 长尾 | `search_actions` + `execute_read_action` / `execute_write_action` |

每个域工具用一个 `action` 参数选择具体操作，例如：

```
wechat_content_read  { "action": "list", "count": 10 }     # 列出草稿
wechat_content_write { "action": "add", "articles": [...] } # 新建草稿
wechat_content_write { "action": "submit", "mediaId": "..." } # 提交发布
```

菜单、二维码、短链、客服账号与会话、账号配额、自动回复、商品卡片、认证配置、OCR 识别与图像处理、翻译与语音识别、微信门店、就医助手等长尾能力未单独建工具，先用 `search_actions` 检索动作 ID（共 157 个，覆盖公众号服务端文档列出的全部接口），再用 `execute_read_action` / `execute_write_action` 执行。服务端 `instructions` 已说明该用法。

各动作对公众号/服务号、是否需要企业认证的要求见下方「[账号类型与接口权限](#账号类型与接口权限)」。

---

## 账号类型与接口权限

调用返回 `48001 api unauthorized` 时，说明**当前账号类型/认证状态没有该接口的权限**，与本服务的实现无关。下表把全部 157 个动作按微信官方文档每个接口页面的「适用范围」逐一标注，便于判断某个能力需要什么样的账号。

> 数据来源：[微信开放文档 · 公众号服务端](https://developers.weixin.qq.com/doc/subscription/api/) 与 [服务号服务端](https://developers.weixin.qq.com/doc/service/api/) 各接口页的「适用范围」，核对日期 2026-11-30。微信会调整权限，以官方文档与「微信开发者平台 → 我的业务 → 公众号/服务号 → 接口管理 → 接口权限与额度」为准。

### 图例与官方定义

| 标记 | 含义 |
| --- | --- |
| ✅ | 该类型账号均可调用（含个人主体、未认证账号） |
| 🔒 仅认证 | 官方原文：「仅允许**企业主体已认证**账号调用，未认证或不支持认证的账号无法调用」 |
| ❌ | 该类型账号不能调用（接口仅向另一类账号开放） |
| — | 本地处理，不调用微信接口 |
| ⚠️ 未收录 | 官方文档已不再收录该接口 |
| 📝 需开通 | 官方未限定账号类型，需先在公众平台申请开通对应能力 |

这里的「公众号」指原订阅号，「服务号」指服务号，与官方文档的命名一致。

### 先看结论

1. **「仅认证」看的是主体和认证状态，不是账号类型。** 企业主体的公众号完成微信认证后，同样能调用标 🔒 的接口；个人主体账号、企业主体未认证账号，不论公众号还是服务号，都调不了。
2. **有一批接口只对服务号开放**：模板消息、按 OpenID 群发、带参数二维码、短链。这些即使是认证过的公众号也拿不到，必须是**企业认证的服务号**。
3. **发布能力（freepublish）和菜单管理对服务号放宽**：服务号无需认证即可调用；公众号必须企业认证。官方另注明：2025 年 7 月起，个人主体账号、企业主体未认证账号及不支持认证的账号已被回收发布接口权限。
4. **个人主体账号能稳定使用的只有 ✅ 这一档**：草稿箱、素材、自动回复规则查询、当前菜单查询、商品卡片、接口额度管理、翻译与语音识别、门店小程序等。

| 权限档位 | 公众号 | 服务号 | 动作数 |
| --- | --- | --- | --- |
| 所有账号可用 | ✅ | ✅ | 46 |
| 服务号直接可用，公众号需企业认证 | 🔒 | ✅ | 8 |
| 两类账号都需企业认证 | 🔒 | 🔒 | 86 |
| 仅企业认证的服务号 | ❌ | 🔒 | 11 |
| 需单独申请开通能力 | 📝 | 📝 | 1 |
| 本地处理 / 官方已下线 | — | — | 5 |

### 按功能分类的完整清单

动作 ID 用于 `execute_read_action` / `execute_write_action`；高频动作也可通过对应的域工具调用。「模式」中只读不改动任何数据，破坏性表示会删除或覆盖已有内容。

<details><summary><b>认证与账号管理</b>（14 个）</summary>

| 动作 ID | 功能 | 模式 | 公众号 | 服务号 | 备注 |
| --- | --- | --- | --- | --- | --- |
| `wechat_auth.configure` | 配置公众号 appId 与 appSecret | 写入 | — | — |  |
| `wechat_auth.get_token` | 获取当前 Access Token（自动刷新） | 只读 | ✅ | ✅ |  |
| `wechat_auth.refresh_token` | 重新获取 Access Token（稳定版模式在有效期内会返回同一 token，不强制失效） | 写入 | ✅ | ✅ |  |
| `wechat_auth.get_config` | 查看当前认证配置 | 只读 | — | — |  |
| `wechat_account.get_quota` | 查询指定接口的每日调用额度与剩余次数 | 只读 | ✅ | ✅ |  |
| `wechat_account.get_rid_info` | 用接口报错返回的 rid 查询请求/响应详情，定位故障 | 只读 | ✅ | ✅ |  |
| `wechat_account.get_api_domain_ip` | 获取微信 API 服务器 IP 列表 | 只读 | ✅ | ✅ |  |
| `wechat_account.clear_quota` | 重置全部接口的每日调用次数（每账号每月仅 10 次清零机会） | 破坏性 | ✅ | ✅ |  |
| `wechat_account.clear_api_quota` | 重置指定接口的每日调用次数 | 破坏性 | ✅ | ✅ |  |
| `wechat_account.change_openid` | 账号迁移后把旧账号（原始ID gh_ 开头）的 openid 转换为新账号的 openid | 只读 | ✅ | ✅ | 仅账号迁移完成后 15 天内可用 |
| `wechat_account.get_callback_ip` | 获取微信推送服务器 IP 列表（用于放行回调来源） | 只读 | ✅ | ✅ |  |
| `wechat_account.check_callback` | 网络通信检测：检测微信服务器到回调地址的 DNS 解析与 ping 连通性 | 只读 | ✅ | ✅ |  |
| `wechat_account.clear_quota_by_secret` | 用 AppSecret 重置全部接口的每日调用次数（access_token 失效时也可用，与 clear_quota 共用每月 10 次机会） | 破坏性 | ✅ | ✅ |  |
| `wechat_account.get_ticket` | 获取 JS-SDK（jsapi）或卡券（wx_card）临时票据 api_ticket | 只读 | ✅ | ✅ |  |

</details>

<details><summary><b>草稿与发布</b>（13 个）</summary>

| 动作 ID | 功能 | 模式 | 公众号 | 服务号 | 备注 |
| --- | --- | --- | --- | --- | --- |
| `wechat_draft.add` | 新建草稿，支持图文消息(news)与图片消息(newspic) | 写入 | ✅ | ✅ |  |
| `wechat_draft.get` | 获取草稿详情 | 只读 | ✅ | ✅ |  |
| `wechat_draft.list` | 获取草稿列表（分页） | 只读 | ✅ | ✅ |  |
| `wechat_draft.count` | 获取草稿总数 | 只读 | ✅ | ✅ |  |
| `wechat_draft.update` | 按索引更新草稿中的指定文章（整篇覆盖，未提供的字段会被清空；改前先用 get 取回全文） | 破坏性 | ✅ | ✅ |  |
| `wechat_draft.delete` | 删除草稿 | 破坏性 | ✅ | ✅ |  |
| `wechat_draft.switch_status` | 查询草稿箱开关状态（官方已废弃，仅兼容存量账号） | 只读 | ✅ | ✅ | 官方已废弃 |
| `wechat_draft.switch_open` | 开启草稿箱，开启后不可关闭（官方已废弃，仅兼容存量账号） | 破坏性 | ✅ | ✅ | 官方已废弃 |
| `wechat_publish.submit` | 将草稿提交发布（异步，需轮询状态） | 写入 | 🔒 仅认证 | ✅ | 2025-07 起个人/未认证公众号被回收 |
| `wechat_publish.get` | 查询发布任务状态与详情 | 只读 | 🔒 仅认证 | ✅ |  |
| `wechat_publish.list` | 获取已成功发布的消息列表 | 只读 | 🔒 仅认证 | ✅ |  |
| `wechat_publish.delete` | 按 article_id + index（从 1 开始）删除已发布文章，操作不可逆 | 破坏性 | 🔒 仅认证 | ✅ |  |
| `wechat_publish.get_article` | 按 article_id 获取已发布图文的完整内容 | 只读 | 🔒 仅认证 | ✅ |  |

</details>

<details><summary><b>素材管理</b>（11 个）</summary>

| 动作 ID | 功能 | 模式 | 公众号 | 服务号 | 备注 |
| --- | --- | --- | --- | --- | --- |
| `wechat_permanent_media.add` | 新增永久素材（图片/语音/视频/图文） | 写入 | ✅ | ✅ |  |
| `wechat_permanent_media.get` | 获取永久素材详情 | 只读 | ✅ | ✅ |  |
| `wechat_permanent_media.list` | 分类型获取永久素材列表 | 只读 | ✅ | ✅ |  |
| `wechat_permanent_media.count` | 获取永久素材总数，用于判断配额占用 | 只读 | ✅ | ✅ |  |
| `wechat_permanent_media.update` | 按索引更新永久图文素材中的指定文章（旧版接口，官方将下线；新流程用 wechat_draft.update） | 破坏性 | ⚠️ 未收录 | ⚠️ 未收录 | 官方文档已下线该接口 |
| `wechat_permanent_media.delete` | 删除永久素材 | 破坏性 | ✅ | ✅ |  |
| `wechat_media_upload.upload` | 上传临时素材（图片/语音/视频/缩略图），3 天后失效 | 写入 | ✅ | ✅ |  |
| `wechat_media_upload.get` | 下载临时素材（图片/语音以 base64 返回，视频返回下载地址） | 只读 | ✅ | ✅ |  |
| `wechat_media_upload.list` | 临时素材列表（微信无此接口，返回不支持说明） | 只读 | — | — |  |
| `wechat_media_upload.get_hd_voice` | 下载 JSSDK uploadVoice 上传的高清语音素材（speex，16K） | 只读 | 🔒 仅认证 | 🔒 仅认证 |  |
| `wechat_upload_img` | 上传图文消息内所需图片，不占用素材库配额 | 写入 | ✅ | ✅ |  |

</details>

<details><summary><b>用户、标签与黑名单</b>（17 个）</summary>

| 动作 ID | 功能 | 模式 | 公众号 | 服务号 | 备注 |
| --- | --- | --- | --- | --- | --- |
| `wechat_user.get_user_list` | 获取关注者 OpenID 列表（分页） | 只读 | 🔒 仅认证 | 🔒 仅认证 |  |
| `wechat_user.get_user_info` | 获取单个用户的基本信息 | 只读 | 🔒 仅认证 | 🔒 仅认证 |  |
| `wechat_user.batch_get_user_info` | 批量获取用户基本信息（最多 100 个） | 只读 | 🔒 仅认证 | 🔒 仅认证 |  |
| `wechat_user.get_user_summary` | 获取用户增减数据（关注/取关） | 只读 | 🔒 仅认证 | 🔒 仅认证 |  |
| `wechat_user.get_user_cumulate` | 获取累计用户数据 | 只读 | 🔒 仅认证 | 🔒 仅认证 |  |
| `wechat_user.set_remark` | 设置用户备注名（覆盖原有备注） | 破坏性 | 🔒 仅认证 | 🔒 仅认证 |  |
| `wechat_tag.create` | 创建用户标签 | 写入 | 🔒 仅认证 | 🔒 仅认证 |  |
| `wechat_tag.get_list` | 获取全部标签列表 | 只读 | 🔒 仅认证 | 🔒 仅认证 |  |
| `wechat_tag.get_tag_users` | 获取标签下的粉丝列表 | 只读 | 🔒 仅认证 | 🔒 仅认证 |  |
| `wechat_tag.update` | 修改标签名称 | 破坏性 | 🔒 仅认证 | 🔒 仅认证 |  |
| `wechat_tag.delete` | 删除标签 | 破坏性 | 🔒 仅认证 | 🔒 仅认证 |  |
| `wechat_tag.batch_tagging` | 批量为用户打标签 | 写入 | 🔒 仅认证 | 🔒 仅认证 |  |
| `wechat_tag.batch_untagging` | 批量为用户取消标签 | 破坏性 | 🔒 仅认证 | 🔒 仅认证 |  |
| `wechat_tag.get_user_tags` | 获取单个用户身上的标签 ID 列表 | 只读 | 🔒 仅认证 | 🔒 仅认证 |  |
| `wechat_blacklist.get_list` | 获取黑名单列表 | 只读 | 🔒 仅认证 | 🔒 仅认证 |  |
| `wechat_blacklist.block` | 拉黑用户，被拉黑者收不到公众号消息 | 写入 | 🔒 仅认证 | 🔒 仅认证 |  |
| `wechat_blacklist.unblock` | 取消拉黑用户 | 破坏性 | 🔒 仅认证 | 🔒 仅认证 |  |

</details>

<details><summary><b>自定义菜单与自动回复</b>（8 个）</summary>

| 动作 ID | 功能 | 模式 | 公众号 | 服务号 | 备注 |
| --- | --- | --- | --- | --- | --- |
| `wechat_menu.create` | 创建自定义菜单 | 写入 | 🔒 仅认证 | ✅ |  |
| `wechat_menu.get` | 获取自定义菜单配置 | 只读 | 🔒 仅认证 | ✅ |  |
| `wechat_menu.get_selfmenu_info` | 查询当前生效的菜单信息 | 只读 | ✅ | ✅ |  |
| `wechat_menu.delete` | 删除自定义菜单 | 破坏性 | 🔒 仅认证 | ✅ |  |
| `wechat_menu.add_conditional` | 创建个性化菜单（按用户群体展示不同菜单） | 写入 | 🔒 仅认证 | 🔒 仅认证 |  |
| `wechat_menu.delete_conditional` | 删除个性化菜单 | 破坏性 | 🔒 仅认证 | 🔒 仅认证 |  |
| `wechat_menu.try_match` | 测试个性化菜单匹配结果（查看指定粉丝会看到的菜单） | 只读 | 🔒 仅认证 | 🔒 仅认证 |  |
| `wechat_auto_reply.get_current_info` | 查询当前自动回复规则（关注回复、消息回复、关键词回复） | 只读 | ✅ | ✅ |  |

</details>

<details><summary><b>消息：模板 / 订阅 / 群发</b>（15 个）</summary>

| 动作 ID | 功能 | 模式 | 公众号 | 服务号 | 备注 |
| --- | --- | --- | --- | --- | --- |
| `wechat_template_msg.send` | 发送模板消息给指定用户 | 写入 | ❌ | 🔒 仅认证 |  |
| `wechat_template_msg.get_all_templates` | 获取账号下已选用的模板列表 | 只读 | ❌ | 🔒 仅认证 |  |
| `wechat_template_msg.get_industry` | 获取账号所属行业信息 | 只读 | ❌ | 🔒 仅认证 |  |
| `wechat_template_msg.add_template` | 从模板库选用模板并获得模板 ID | 写入 | ❌ | 🔒 仅认证 |  |
| `wechat_template_msg.set_industry` | 设置账号所属行业，会删除原行业下已添加的模板 | 破坏性 | ❌ | 🔒 仅认证 |  |
| `wechat_template_msg.delete` | 删除账号下的指定模板 | 破坏性 | ❌ | 🔒 仅认证 |  |
| `wechat_subscribe_msg.send` | 发送一次性订阅通知给授权用户 | 写入 | 🔒 仅认证 | 🔒 仅认证 |  |
| `wechat_mass_send.send_by_tag` | 按标签群发消息 | 写入 | 🔒 仅认证 | 🔒 仅认证 |  |
| `wechat_mass_send.send_by_openid` | 按 OpenID 列表群发消息（仅认证服务号，2~10000 人） | 写入 | ❌ | 🔒 仅认证 |  |
| `wechat_mass_send.preview` | 预览群发消息（会真实发送给指定用户查看样式） | 写入 | 🔒 仅认证 | 🔒 仅认证 |  |
| `wechat_mass_send.delete` | 删除群发消息 | 破坏性 | 🔒 仅认证 | 🔒 仅认证 |  |
| `wechat_mass_send.get_status` | 查询群发消息发送状态 | 只读 | 🔒 仅认证 | 🔒 仅认证 |  |
| `wechat_mass_send.get_speed` | 获取群发速度 | 只读 | 🔒 仅认证 | 🔒 仅认证 |  |
| `wechat_mass_send.set_speed` | 设置群发速度（覆盖原设置，0=80w/分钟 … 4=10w/分钟） | 破坏性 | 🔒 仅认证 | 🔒 仅认证 |  |
| `wechat_mass_send.upload_news` | 上传群发用的图文消息素材（官方已建议改用草稿箱） | 写入 | 🔒 仅认证 | 🔒 仅认证 | 官方建议改用草稿箱 |

</details>

<details><summary><b>客服</b>（21 个）</summary>

| 动作 ID | 功能 | 模式 | 公众号 | 服务号 | 备注 |
| --- | --- | --- | --- | --- | --- |
| `wechat_customer_service.get_records` | 获取客服聊天记录 | 只读 | 🔒 仅认证 | 🔒 仅认证 |  |
| `wechat_customer_service.send_text` | 发送客服文本消息 | 写入 | 🔒 仅认证 | 🔒 仅认证 |  |
| `wechat_customer_service.send_image` | 发送客服图片消息 | 写入 | 🔒 仅认证 | 🔒 仅认证 |  |
| `wechat_customer_service.send_voice` | 发送客服语音消息 | 写入 | 🔒 仅认证 | 🔒 仅认证 |  |
| `wechat_customer_service.send_video` | 发送客服视频消息 | 写入 | 🔒 仅认证 | 🔒 仅认证 |  |
| `wechat_customer_service.send_music` | 发送客服音乐消息 | 写入 | 🔒 仅认证 | 🔒 仅认证 |  |
| `wechat_customer_service.send_news` | 发送客服图文消息 | 写入 | 🔒 仅认证 | 🔒 仅认证 |  |
| `wechat_customer_service.send_mpnews` | 发送客服图文素材消息 | 写入 | 🔒 仅认证 | 🔒 仅认证 |  |
| `wechat_customer_service.typing` | 向用户下发或取消“正在输入”状态 | 写入 | 🔒 仅认证 | 🔒 仅认证 |  |
| `wechat_kf_account.get_list` | 获取客服账号列表 | 只读 | 🔒 仅认证 | 🔒 仅认证 |  |
| `wechat_kf_account.add` | 添加客服账号 | 写入 | 🔒 仅认证 | 🔒 仅认证 |  |
| `wechat_kf_account.update` | 修改客服账号信息 | 破坏性 | 🔒 仅认证 | 🔒 仅认证 |  |
| `wechat_kf_account.delete` | 删除客服账号 | 破坏性 | 🔒 仅认证 | 🔒 仅认证 |  |
| `wechat_kf_account.get_online_list` | 获取在线客服列表（含接待中会话数） | 只读 | 🔒 仅认证 | 🔒 仅认证 |  |
| `wechat_kf_account.invite_worker` | 邀请个人微信号绑定客服账号 | 写入 | 🔒 仅认证 | 🔒 仅认证 |  |
| `wechat_kf_account.upload_head_img` | 设置客服头像（覆盖原头像） | 破坏性 | 🔒 仅认证 | 🔒 仅认证 |  |
| `wechat_kf_session.create` | 为用户创建会话，接入指定客服 | 写入 | 🔒 仅认证 | 🔒 仅认证 |  |
| `wechat_kf_session.close` | 关闭客服与用户之间的会话 | 破坏性 | 🔒 仅认证 | 🔒 仅认证 |  |
| `wechat_kf_session.get_session` | 查询用户当前的客服会话状态 | 只读 | 🔒 仅认证 | 🔒 仅认证 |  |
| `wechat_kf_session.get_session_list` | 查询指定客服当前的会话列表 | 只读 | 🔒 仅认证 | 🔒 仅认证 |  |
| `wechat_kf_session.get_wait_case` | 查询未接入的客服会话队列 | 只读 | 🔒 仅认证 | 🔒 仅认证 |  |

</details>

<details><summary><b>留言与商品卡片</b>（9 个）</summary>

| 动作 ID | 功能 | 模式 | 公众号 | 服务号 | 备注 |
| --- | --- | --- | --- | --- | --- |
| `wechat_comment.list` | 查看指定文章的评论数据 | 只读 | 🔒 仅认证 | 🔒 仅认证 |  |
| `wechat_comment.open` | 打开已群发文章的评论功能 | 写入 | 🔒 仅认证 | 🔒 仅认证 |  |
| `wechat_comment.close` | 关闭已群发文章的评论功能 | 破坏性 | 🔒 仅认证 | 🔒 仅认证 |  |
| `wechat_comment.mark_elect` | 把评论标记为精选 | 写入 | 🔒 仅认证 | 🔒 仅认证 |  |
| `wechat_comment.unmark_elect` | 取消评论的精选标记 | 破坏性 | 🔒 仅认证 | 🔒 仅认证 |  |
| `wechat_comment.reply` | 回复评论 | 写入 | 🔒 仅认证 | 🔒 仅认证 |  |
| `wechat_comment.delete` | 删除评论 | 破坏性 | 🔒 仅认证 | 🔒 仅认证 |  |
| `wechat_comment.delete_reply` | 删除评论的回复 | 破坏性 | 🔒 仅认证 | 🔒 仅认证 |  |
| `wechat_product_card` | 获取视频号小店商品卡片的 DOM 结构与 product_key | 只读 | ✅ | ✅ |  |

</details>

<details><summary><b>二维码与短链</b>（5 个）</summary>

| 动作 ID | 功能 | 模式 | 公众号 | 服务号 | 备注 |
| --- | --- | --- | --- | --- | --- |
| `wechat_qrcode.create_temp` | 创建临时二维码（可设有效期，最长 30 天） | 写入 | ❌ | 🔒 仅认证 |  |
| `wechat_qrcode.create_permanent` | 创建永久二维码 | 写入 | ❌ | 🔒 仅认证 |  |
| `wechat_qrcode.get_url` | 通过 ticket 换取二维码图片 URL | 只读 | — | — |  |
| `wechat_short_url.generate` | 长信息转短 key（不超过 4KB，需用 fetch 还原） | 写入 | ❌ | 🔒 仅认证 |  |
| `wechat_short_url.fetch` | 短 key 还原为长信息 | 只读 | ❌ | 🔒 仅认证 |  |

</details>

<details><summary><b>数据统计</b>（19 个）</summary>

| 动作 ID | 功能 | 模式 | 公众号 | 服务号 | 备注 |
| --- | --- | --- | --- | --- | --- |
| `wechat_statistics.get_article_read` | 获取发表内容每日阅读数据（含来源场景） | 只读 | 🔒 仅认证 | 🔒 仅认证 |  |
| `wechat_statistics.get_article_share` | 获取发表内容每日分享数据 | 只读 | 🔒 仅认证 | 🔒 仅认证 |  |
| `wechat_statistics.get_biz_summary` | 获取发表内容概况总数据（跨度最多 30 天） | 只读 | 🔒 仅认证 | 🔒 仅认证 |  |
| `wechat_statistics.get_article_total_detail` | 获取发表内容详细数据（完读率、阅读时长、跳出位置） | 只读 | 🔒 仅认证 | 🔒 仅认证 |  |
| `wechat_statistics.get_article_summary` | 【旧接口·已停止维护】图文群发每日数据 | 只读 | 🔒 仅认证 | 🔒 仅认证 |  |
| `wechat_statistics.get_article_total` | 【旧接口·已停止维护】图文群发总数据 | 只读 | 🔒 仅认证 | 🔒 仅认证 |  |
| `wechat_statistics.get_user_read` | 【旧接口·已停止维护】图文阅读概况数据 | 只读 | 🔒 仅认证 | 🔒 仅认证 |  |
| `wechat_statistics.get_user_share` | 【旧接口·已停止维护】图文分享转发数据 | 只读 | 🔒 仅认证 | 🔒 仅认证 |  |
| `wechat_statistics.get_upstream_message` | 消息发送概况数据 | 只读 | 🔒 仅认证 | 🔒 仅认证 |  |
| `wechat_statistics.get_interface_summary` | 接口调用分析数据 | 只读 | 🔒 仅认证 | 🔒 仅认证 |  |
| `wechat_statistics.get_interface_summary_hour` | 接口调用分时数据 | 只读 | 🔒 仅认证 | 🔒 仅认证 |  |
| `wechat_statistics.get_upstream_message_hour` | 消息发送分时数据（跨度 1 天） | 只读 | 🔒 仅认证 | 🔒 仅认证 |  |
| `wechat_statistics.get_upstream_message_week` | 消息发送周数据 | 只读 | 🔒 仅认证 | 🔒 仅认证 |  |
| `wechat_statistics.get_upstream_message_month` | 消息发送月数据 | 只读 | 🔒 仅认证 | 🔒 仅认证 |  |
| `wechat_statistics.get_upstream_message_dist` | 消息发送分布数据（跨度最多 15 天） | 只读 | 🔒 仅认证 | 🔒 仅认证 |  |
| `wechat_statistics.get_upstream_message_dist_week` | 消息发送分布周数据 | 只读 | 🔒 仅认证 | 🔒 仅认证 |  |
| `wechat_statistics.get_upstream_message_dist_month` | 消息发送分布月数据 | 只读 | 🔒 仅认证 | 🔒 仅认证 |  |
| `wechat_statistics.get_user_read_hour` | 图文阅读分时数据（跨度 1 天） | 只读 | 🔒 仅认证 | 🔒 仅认证 |  |
| `wechat_statistics.get_user_share_hour` | 图文转发分时数据（跨度 1 天） | 只读 | 🔒 仅认证 | 🔒 仅认证 |  |

</details>

<details><summary><b>智能接口：翻译、语音、OCR、图像</b>（12 个）</summary>

| 动作 ID | 功能 | 模式 | 公众号 | 服务号 | 备注 |
| --- | --- | --- | --- | --- | --- |
| `wechat_ai.translate` | 微信翻译：中英互译（单次不超过 600 字节） | 只读 | ✅ | ✅ |  |
| `wechat_ai.voice_upload` | 上传 mp3 语音文件做语音识别（16k 单声道，最大 1M） | 写入 | ✅ | ✅ |  |
| `wechat_ai.voice_result` | 获取语音识别结果（与 voice_upload 使用同一 voiceId） | 只读 | ✅ | ✅ |  |
| `wechat_ocr.idcard` | OCR 身份证识别（正反面） | 只读 | 🔒 仅认证 | 🔒 仅认证 |  |
| `wechat_ocr.bankcard` | OCR 银行卡识别 | 只读 | 🔒 仅认证 | 🔒 仅认证 |  |
| `wechat_ocr.driving` | OCR 行驶证识别 | 只读 | 🔒 仅认证 | 🔒 仅认证 |  |
| `wechat_ocr.driving_license` | OCR 驾驶证识别 | 只读 | 🔒 仅认证 | 🔒 仅认证 |  |
| `wechat_ocr.biz_license` | OCR 营业执照识别 | 只读 | 🔒 仅认证 | 🔒 仅认证 |  |
| `wechat_ocr.comm` | OCR 通用印刷体识别 | 只读 | 🔒 仅认证 | 🔒 仅认证 |  |
| `wechat_ocr.menu` | OCR 菜单识别（菜品名与价格） | 只读 | 🔒 仅认证 | 🔒 仅认证 |  |
| `wechat_ocr.ai_crop` | 图片智能裁剪（按宽高比给出主体裁剪框） | 只读 | 🔒 仅认证 | 🔒 仅认证 |  |
| `wechat_ocr.qrcode` | 识别图片中的二维码、条码、DataMatrix、PDF417 | 只读 | 🔒 仅认证 | 🔒 仅认证 |  |

</details>

<details><summary><b>微信门店</b>（12 个）</summary>

| 动作 ID | 功能 | 模式 | 公众号 | 服务号 | 备注 |
| --- | --- | --- | --- | --- | --- |
| `wechat_store.get_merchant_category` | 拉取门店小程序的一级/二级类目 | 只读 | ✅ | ✅ |  |
| `wechat_store.apply_merchant` | 创建门店小程序（提交审核） | 写入 | ✅ | ✅ |  |
| `wechat_store.get_merchant_audit_info` | 查询门店小程序审核结果 | 只读 | ✅ | ✅ |  |
| `wechat_store.modify_merchant` | 修改门店小程序头像与简介（覆盖原信息） | 破坏性 | ✅ | ✅ |  |
| `wechat_store.get_district` | 获取省市区三级地区信息（含地区 ID） | 只读 | ✅ | ✅ |  |
| `wechat_store.search_map_poi` | 按地区与关键词搜索腾讯地图门店信息 | 只读 | ✅ | ✅ |  |
| `wechat_store.create_map_poi` | 在腾讯地图中创建门店 | 写入 | ✅ | ✅ |  |
| `wechat_store.add_store` | 新增门店（提交审核） | 写入 | ✅ | ✅ |  |
| `wechat_store.get_store_info` | 获取门店详情 | 只读 | ✅ | ✅ |  |
| `wechat_store.get_store_list` | 获取门店列表（分页） | 只读 | ✅ | ✅ |  |
| `wechat_store.update_store` | 更新门店图片、电话、营业时间等信息（覆盖原信息） | 破坏性 | ✅ | ✅ |  |
| `wechat_store.del_store` | 删除门店 | 破坏性 | ✅ | ✅ |  |

</details>

<details><summary><b>微信就医助手</b>（1 个）</summary>

| 动作 ID | 功能 | 模式 | 公众号 | 服务号 | 备注 |
| --- | --- | --- | --- | --- | --- |
| `wechat_medical.send_msg` | 下发就医助手消息（挂号、候诊、缴费等，需申请开通） | 写入 | 📝 需开通 | 📝 需开通 | 需先申请开通就医助手 |

</details>

### 遇到 48001 怎么办

- 先在上表找到该动作：标 🔒 的需要**企业主体 + 微信认证**；标 ❌ 的需要**换成服务号**。个人主体账号无法通过认证获得这些权限。
- 表中标 ✅ 却仍返回 48001：到「微信开发者平台 → 我的业务 → 公众号/服务号 → 接口管理 → 接口权限与额度」核对该接口状态，并检查账号是否被限制、AppID 是否对应预期的账号。
- 可用 `wechat_account.get_rid_info` 传入报错中的 `rid` 查看微信侧的请求详情。

---

## 配置

| 环境变量 | 说明 |
| --- | --- |
| `WECHAT_APP_ID` / `WECHAT_APP_SECRET` | 公众号凭据（也可用 `-a` / `-s`） |
| `WECHAT_MCP_SECRET_KEY` | 敏感字段加密密钥；未设置时自动生成本地密钥 |
| `WECHAT_MCP_SECRET_KEY_FILE` | 本地密钥文件路径，默认 `./data/.secret-key` |
| `DB_PATH` | 数据库路径，默认 `./data/wechat-mcp.db` |
| `MCP_HTTP_TOKEN` | HTTP 模式下的 Bearer 鉴权令牌 |
| `CORS_ORIGIN` | HTTP 模式下的来源白名单（逗号分隔） |
| `DEBUG` | 开启调试日志 |

AppID / AppSecret 获取：微信公众平台 → 开发 → 基本配置。

---

## 远程部署（Streamable HTTP）

```bash
MCP_HTTP_TOKEN=$(openssl rand -hex 32) \
CORS_ORIGIN=https://your-client.example \
npx wechat-official-account-mcp mcp -m http -p 3000
```

| 端点 | 说明 |
| --- | --- |
| `POST /mcp` | MCP 端点（无状态） |
| `GET /healthz` | 探活，不鉴权 |

> ⚠️ **微信 IP 白名单**：公众号 API 要求调用方 IP 在账号后台白名单内，否则报 `40164 invalid ip`。
> 部署到服务器后，需把该服务器出口 IP 加入「公众号后台 → 开发 → 基本配置 → IP 白名单」。

`--mode sse` 保留但已废弃（该传输无鉴权且被 MCP 规范取代），建议改用 `http`。

也可以直接用 Docker：`docker compose up -d`（见 `docker-compose.yml`）。
systemd + nginx 常驻部署的配置与运维步骤与环境强相关，不入库，保存在本地 `deploy/`。

---

## 开发

```bash
npm install
npm run dev -- mcp -a <app_id> -s <app_secret>   # 开发模式
npm run check && npm run lint && npm test         # 静态检查与测试
npm run verify                                    # 端到端校验（协议层 / 字段映射 / HTTP 鉴权）
npm run build                                     # 构建到 dist/
```

**相关文档**：[CHANGELOG](./CHANGELOG.md) · [CLAUDE.md](./CLAUDE.md)（架构与开发规范）· [微信官方文档](https://developers.weixin.qq.com/doc/) · [MCP 规范](https://modelcontextprotocol.io/)

---

## 安全

- **凭据加密**：`app_secret` / `access_token` / `encoding_aes_key` 默认 AES 加密落库（`enc:` 前缀）；日志对敏感字段脱敏
- **HTTP 鉴权**：`--mode http` 下设置 `MCP_HTTP_TOKEN` 后所有 `/mcp` 请求需带 `Authorization: Bearer`，未设置时启动即告警
- **CORS**：仅接受 `CORS_ORIGIN` 白名单内的来源，不使用通配符
- **输入校验**：全部工具经 Zod schema 运行时校验，HTML 内容经 `sanitizeHtmlContent()` 清理
- **凭据不外泄**：`wechat_auth` 的返回只含 `appId` 与布尔标记，不返回任何密钥或令牌

---

## 许可证

[MIT](./LICENSE) · 作者 xwang152-jack &lt;xwang152@163.com&gt;
