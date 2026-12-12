# 飞书集成

在 easyBlog 中通过系统浏览器授权飞书，即可将新版文档或知识库节点内的新版文档纳入同步范围。easyBlog 直接调用飞书开放平台 API，无需安装 lark CLI，也不使用中转服务。

## 首次配置

1. 在[飞书开放平台](https://open.feishu.cn/app)创建企业自建应用，确认自己的飞书账号在应用可用范围内。也可在 easyBlog 的**设置 → 飞书 → 配置飞书**中点击**打开飞书开放平台**直达开发者后台。记录应用的 **App ID** 和 **App Secret**。
2. 在 easyBlog 点击**复制权限清单**，将 JSON 粘贴到飞书应用的**权限管理 → 批量导入/导出权限 → 导入**。确认新增权限后，按组织流程发布应用版本或申请管理员审批。清单只包含以下用户身份权限：
   - `offline_access`：授权后允许刷新令牌。
   - `docx:document:readonly`：读取新版文档和内容块。
   - `docs:document.media:download`：下载文档中的图片和附件。
   - `wiki:wiki:readonly`：列出知识库和我的文档库，读取节点和子页面。
   - `space:document:retrieve`：浏览云空间文件夹。在授权表单勾选**同时授权浏览云空间文件夹**时才会请求。
3. 在应用的**安全设置 → 重定向 URL**添加 `http://localhost:8765/callback`，可在 easyBlog 中点击**复制回调地址**后粘贴。
4. 在 macOS 或 Windows 的 easyBlog 桌面应用打开**设置 → 飞书 → 配置飞书**，填写 App ID 和 App Secret，然后点击**打开浏览器授权**。使用有文档访问权限的飞书账号完成授权。
5. 返回 easyBlog，在**内容来源 → 添加内容来源 → 飞书文档或知识库**，从**我的文档库**、**知识库**或**云空间**浏览并选择来源。列表受当前飞书账号的访问权限限制；没有列出的内容可以用**手动粘贴链接**添加。创建同步范围、绑定 GitHub 目标，再从 Dashboard 检查变更。知识库可勾选整个子树或单独勾选节点。

App Secret 和刷新令牌保存在系统钥匙串或 Windows 凭据管理器，访问令牌只保存在内存中。授权失效时，在**设置 → 飞书**点击**重新授权飞书**。 macOS 首次读取已保存的授权时可能要求钥匙串许可。旧版授权分成多条记录；如果升级后仍连续看到这些旧记录的提示，可以取消弹窗并重新授权，新授权将写入一条记录，无需读取旧记录。

`http://localhost:8765/callback` 是浏览器授权后的回调地址。easyBlog 只在点击**打开浏览器授权**后临时监听这个端口，等待最多 5 分钟。平时访问它会连接失败；无需在终端运行 `curl`，在同一台电脑的浏览器里完成飞书授权即可。

## 同步行为

- 同步以飞书文档 ID 标识文章，在同一知识库范围内移动或改名时可以继续跟踪。知识库的快捷方式指向同一文档时只发布一份。
- 常用文档块转换成 Markdown，图片和文件块一起进入发布预览。评论、人员提及、内联附件和暂不支持的交互块不发布；预览会提示转换中被省略或简化的内容。
- 遇到文档不可访问、节点不再出现在范围内或读取失败时，保留上次发布记录。只有飞书明确返回文档已删除时才生成可评审的删除项，仍需用户确认发布。
- 同步范围决定检查哪些文档。检测到的飞书变更默认不勾选。只更新父页面时，在该文档旁点**仅评审此项**；要一起发布多篇时，勾选后点**评审所选**。未纳入本次发布的文档继续留在待发布列表。
- 目前为手动、单向同步。每次发布仍需检查、预览和确认。

实现所依据的飞书官方文档：[获取授权码](https://open.feishu.cn/document/authentication-management/access-token/obtain-oauth-code)、[交换授权码（PKCE，v2）](https://open.feishu.cn/document/authentication-management/access-token/get-user-access-token)、[刷新用户访问令牌](https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/authentication-management/access-token/refresh-user-access-token-v3)、[获取文档所有块](https://open.feishu.cn/document/server-docs/docs/docs/docx-v1/document/list)、[获取知识库节点](https://open.feishu.cn/document/server-docs/docs/wiki-v2/space-node/get_node)、[下载素材](https://open.feishu.cn/document/server-docs/docs/drive-v1/media/download)。
