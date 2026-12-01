/**
 * The dictionary of the OpenCLI login-profile section. These are NOT the storageState "login profiles" of the access
 * group (`auth*` keys): they only name a Chrome profile that OpenCLI drives, so the wording says "OpenCLI" throughout.
 * @module dsh-browser/client/locales-login
 */
export declare const zhLogin: {
    readonly groupLogin: "OpenCLI 登录 profile";
    readonly groupLoginSub: "平台搜索用哪个 Chrome profile 里的登录；连接状态与最近一次结果";
    readonly loginProfiles: "OpenCLI 登录 profile";
    readonly loginProfilesHint: "一个 profile 对应一个装了 Browser Bridge 扩展的 Chrome profile，并列出它已登录的平台。";
    readonly loginProfilesHelp: "平台搜索（Web Search Pro）会按平台选 profile：只有一个 profile 列了该平台就用它；列了该平台的有多个就用默认 profile（不在其中则取名称排第一的）；都没列就用默认 profile。留空 = 不启用，行为和以前完全一样。这里只记 OpenCLI 的 profile 名，登录留在你的 Chrome 里；与上面“登录与权限”里的 storageState 登录 profile 是两回事。";
    readonly loginProfilesEmpty: "还没有 OpenCLI 登录 profile。";
    readonly loginAdd: "新增 profile";
    readonly loginEdit: "编辑 OpenCLI 登录 profile";
    readonly loginNew: "新增 OpenCLI 登录 profile";
    readonly loginId: "名称";
    readonly loginIdHint: "小写字母、数字、- 与 _，1–32 个字符，创建后不可改。";
    readonly loginIdInvalid: "名称只能含小写字母、数字、- 与 _，1–32 个字符。";
    readonly loginIdExists: "已有同名 profile。";
    readonly loginIdLimit: "最多 16 个 profile。";
    readonly loginLabel: "显示名";
    readonly loginLabelHint: "1–40 个字符，只用于显示。";
    readonly loginLabelInvalid: "显示名需要 1–40 个字符。";
    readonly loginOpencli: "OpenCLI profile";
    readonly loginOpencliHint: "OpenCLI 的别名或 contextId（--profile 的值）；留空 = OpenCLI 自己的默认 profile。";
    readonly loginOpencliInvalid: "1–64 个字符，不含空白，不以 - 开头。";
    readonly loginOpencliDefault: "（OpenCLI 默认）";
    readonly loginPlatforms: "已登录的平台";
    readonly loginPlatformsHint: "回车添加，写 Web Search Pro 的平台 id，例如 zhihu、weibo。";
    readonly loginPlatformInvalid: "只能用小写字母、数字、- 与 _，1–32 个字符。";
    readonly loginPlatformLimit: "最多 50 个平台。";
    readonly loginPlatformsCount: "{n} 个平台";
    readonly loginNoPlatforms: "没有列平台";
    readonly loginRemove: "删除此 profile";
    readonly loginRemoveConfirm: "确认删除";
    readonly loginRemoveNote: "保存后才生效；默认 profile 若指向它会一并清空。";
    readonly defaultLoginProfile: "默认 OpenCLI 登录 profile";
    readonly defaultLoginProfileHint: "没有 profile 列出的平台用它；只有一个 profile 时它自动是默认。";
    readonly defaultLoginProfileNone: "（不指定）";
    readonly defaultLoginProfileMissing: "（不存在）";
    readonly loginStatus: "状态";
    readonly loginStatusHint: "只显示已保存的 profile。状态只记录结果和时间，不含账号名、身份或 cookie；只有你点“检查”才会访问站点。";
    readonly loginStatusLoading: "读取中…";
    readonly loginStatusUnavailable: "读不到状态（插件版本较旧或未响应）。";
    readonly loginStatusEmpty: "保存 profile 后在这里显示状态。";
    readonly loginRefresh: "刷新";
    readonly loginConnectedYes: "已连接";
    readonly loginConnectedNo: "未连接";
    readonly loginConnectedUnknown: "不知道";
    readonly loginStateReady: "可用";
    readonly loginStateNeedsLogin: "需要登录";
    readonly loginStateUnverified: "未确认";
    readonly loginStateBlocked: "被拦";
    readonly loginStateNone: "未检查";
    readonly loginEvidenceObserved: "搜索";
    readonly loginEvidenceChecked: "检查";
    readonly loginSource: "来源";
    readonly loginAgoNow: "刚刚";
    readonly loginAgoMinutes: "{n} 分钟前";
    readonly loginAgoHours: "{n} 小时前";
    readonly loginAgoDays: "{n} 天前";
    readonly loginCheck: "检查";
    readonly loginChecking: "检查中…";
    readonly loginCheckTitle: "用 opencli 的 whoami 查这个 profile 在该平台是否已登录（会访问站点一次）";
    readonly loginUnsaved: "有未保存的修改：状态按已保存的配置显示。";
};
export declare const enLogin: Record<keyof typeof zhLogin, string>;
