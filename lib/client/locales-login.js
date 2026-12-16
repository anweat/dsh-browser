/**
 * The dictionary of the OpenCLI login-profile section. These are NOT the storageState "login profiles" of the access
 * group (`auth*` keys): they only name a Chrome profile that OpenCLI drives, so the wording says "OpenCLI" throughout.
 * @module dsh-browser/client/locales-login
 */
export const zhLogin = {
    groupLogin: 'OpenCLI 登录 profile', groupLoginSub: '平台搜索用哪个 Chrome profile 里的登录；连接状态与最近一次结果',
    loginProfiles: 'OpenCLI 登录 profile', loginProfilesHint: '一个 profile 对应一个装了 Browser Bridge 扩展的 Chrome profile，并列出它已登录的平台。',
    loginProfilesHelp: '平台搜索（Web Search Pro）会按平台选 profile：只有一个 profile 列了该平台就用它；列了该平台的有多个就用默认 profile（不在其中则取名称排第一的）；都没列就用默认 profile。留空 = 不启用，行为和以前完全一样。这里只记 OpenCLI 的 profile 名，登录留在你的 Chrome 里；与上面“登录与权限”里的 storageState 登录 profile 是两回事。',
    loginProfilesEmpty: '还没有 OpenCLI 登录 profile。', loginAdd: '新增 profile', loginEdit: '编辑 OpenCLI 登录 profile', loginNew: '新增 OpenCLI 登录 profile',
    loginId: '名称', loginIdHint: '小写字母、数字、- 与 _，1–32 个字符，创建后不可改。', loginIdInvalid: '名称只能含小写字母、数字、- 与 _，1–32 个字符。', loginIdExists: '已有同名 profile。', loginIdLimit: '最多 16 个 profile。',
    loginLabel: '显示名', loginLabelHint: '1–40 个字符，只用于显示。', loginLabelInvalid: '显示名需要 1–40 个字符。',
    loginOpencli: 'OpenCLI profile', loginOpencliHint: 'OpenCLI 的别名或 contextId（--profile 的值）；留空 = OpenCLI 自己的默认 profile。', loginOpencliInvalid: '1–64 个字符，不含空白，不以 - 开头。', loginOpencliDefault: '（OpenCLI 默认）',
    loginPlatforms: '已登录的平台', loginPlatformsHint: '回车添加，写 Web Search Pro 的平台 id，例如 zhihu、weibo。', loginPlatformInvalid: '只能用小写字母、数字、- 与 _，1–32 个字符。', loginPlatformLimit: '最多 50 个平台。', loginPlatformsCount: '{n} 个平台', loginNoPlatforms: '没有列平台',
    loginRemove: '删除此 profile', loginRemoveConfirm: '确认删除', loginRemoveNote: '保存后才生效；默认 profile 若指向它会一并清空。',
    defaultLoginProfile: '默认 OpenCLI 登录 profile', defaultLoginProfileHint: '没有 profile 列出的平台用它；只有一个 profile 时它自动是默认。', defaultLoginProfileNone: '（不指定）', defaultLoginProfileMissing: '（不存在）',
    loginStatus: '状态', loginStatusHint: '只显示已保存的 profile。状态只记录结果和时间，不含账号名、身份或 cookie；只有你点“检查”才会访问站点。',
    loginStatusLoading: '读取中…', loginStatusUnavailable: '读不到状态（插件版本较旧或未响应）。', loginStatusEmpty: '保存 profile 后在这里显示状态。', loginRefresh: '刷新',
    loginConnectedYes: '已连接', loginConnectedNo: '未连接', loginConnectedUnknown: '不知道',
    loginStateReady: '可用', loginStateNeedsLogin: '需要登录', loginStateUnverified: '未确认', loginStateBlocked: '被拦', loginStateNone: '未检查',
    loginEvidenceObserved: '搜索', loginEvidenceChecked: '检查', loginSource: '来源',
    loginAgoNow: '刚刚', loginAgoMinutes: '{n} 分钟前', loginAgoHours: '{n} 小时前', loginAgoDays: '{n} 天前',
    loginCheck: '检查', loginChecking: '检查中…', loginCheckTitle: '用 opencli 的 whoami 查这个 profile 在该平台是否已登录（会访问站点一次）',
    loginUnsaved: '有未保存的修改：状态按已保存的配置显示。',
};
export const enLogin = {
    groupLogin: 'OpenCLI login profiles', groupLoginSub: 'Which Chrome profile a platform search logs in through; connection and the latest result',
    loginProfiles: 'OpenCLI login profiles', loginProfilesHint: 'A profile stands for one Chrome profile that has the Browser Bridge extension, and lists the platforms it is logged in to.',
    loginProfilesHelp: 'A platform search (Web Search Pro) picks the profile by platform: if exactly one profile lists it, that one; if several do, the default profile (or, when the default is not among them, the first by name); if none does, the default profile. Empty = off, behaves exactly as before. Only the OpenCLI profile name is kept here; the logins stay in your Chrome. This is not the storageState login profile of "Sign-in and permissions" above.',
    loginProfilesEmpty: 'No OpenCLI login profiles yet.', loginAdd: 'Add profile', loginEdit: 'Edit OpenCLI login profile', loginNew: 'New OpenCLI login profile',
    loginId: 'Name', loginIdHint: 'Lowercase letters, digits, - and _, 1 to 32 characters; fixed once created.', loginIdInvalid: 'Use lowercase letters, digits, - and _, 1 to 32 characters.', loginIdExists: 'A profile with this name exists.', loginIdLimit: 'At most 16 profiles.',
    loginLabel: 'Label', loginLabelHint: '1 to 40 characters, shown only here.', loginLabelInvalid: 'The label needs 1 to 40 characters.',
    loginOpencli: 'OpenCLI profile', loginOpencliHint: 'An OpenCLI alias or contextId (the value of --profile); empty = OpenCLI\'s own default profile.', loginOpencliInvalid: '1 to 64 characters, no whitespace, not starting with -.', loginOpencliDefault: '(OpenCLI default)',
    loginPlatforms: 'Logged-in platforms', loginPlatformsHint: 'Press Enter to add; Web Search Pro platform ids such as zhihu, weibo.', loginPlatformInvalid: 'Lowercase letters, digits, - and _, 1 to 32 characters.', loginPlatformLimit: 'At most 50 platforms.', loginPlatformsCount: '{n} platforms', loginNoPlatforms: 'no platforms listed',
    loginRemove: 'Remove this profile', loginRemoveConfirm: 'Confirm removal', loginRemoveNote: 'Takes effect after saving; a default that names it is cleared with it.',
    defaultLoginProfile: 'Default OpenCLI login profile', defaultLoginProfileHint: 'Used for a platform no profile lists; with exactly one profile it is the default automatically.', defaultLoginProfileNone: '(none)', defaultLoginProfileMissing: '(does not exist)',
    loginStatus: 'Status', loginStatusHint: 'Shows saved profiles only. Status keeps results and times, never account names, identities or cookies; a site is visited only when you press "Check".',
    loginStatusLoading: 'Loading…', loginStatusUnavailable: 'The status could not be read (an older plugin, or no answer).', loginStatusEmpty: 'Save a profile to see its status here.', loginRefresh: 'Refresh',
    loginConnectedYes: 'connected', loginConnectedNo: 'not connected', loginConnectedUnknown: 'unknown',
    loginStateReady: 'ready', loginStateNeedsLogin: 'needs login', loginStateUnverified: 'unconfirmed', loginStateBlocked: 'blocked', loginStateNone: 'not checked',
    loginEvidenceObserved: 'search', loginEvidenceChecked: 'check', loginSource: 'source',
    loginAgoNow: 'just now', loginAgoMinutes: '{n} min ago', loginAgoHours: '{n} h ago', loginAgoDays: '{n} d ago',
    loginCheck: 'Check', loginChecking: 'Checking…', loginCheckTitle: 'Ask opencli whoami whether this profile is logged in on the platform (visits the site once)',
    loginUnsaved: 'Unsaved edits: the status follows the saved configuration.',
};
//# sourceMappingURL=locales-login.js.map