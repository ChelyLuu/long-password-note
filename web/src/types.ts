export interface LabelItem {
  value: string;
  icon: string;
  // 服务端分配的稳定 id：改名级联靠它识别「同一项被改名」，
  // 避免「删一个再新增一个」被误判为改名而批量错改历史
  id?: string;
}

export interface Prefs {
  theme: 'light' | 'dark' | 'system';
  accent: string;
  lang: string;
  density: 'comfortable' | 'compact';
  autoLock: number;
  clipboardClear: number;
  maskPassword: boolean;
  startPage: string;
  folders?: LabelItem[];
  accounts?: LabelItem[];
  categories?: { expense: LabelItem[]; income: LabelItem[] };
  vaultCards?: boolean;
  ledgerCards?: boolean;
}
export interface User {
  id: string;
  username: string;
  displayName: string;
  email: string;
  role: 'admin' | 'user';
  status: 'active' | 'disabled';
  avatarColor: string;
  avatar?: string;
  mfaEnabled: boolean;
  passwordChangedAt: string;
  prefs: Prefs;
  createdAt: string;
  lastLoginAt: string | null;
  lastLoginIp: string;
  counts?: { vault: number; ledger: number; notes: number };
  online?: boolean;
  keyEscrowed?: boolean;
}
export interface SessionItem {
  id: string;
  ip: string;
  ua: string;
  createdAt: string;
  expiresAt: string;
  isCurrent: boolean;
}
export interface MfaSetup {
  enabled: boolean;
  secret?: string;
  uri?: string;
}
export interface Meta {
  app: string; version: string; serverVersion?: string; siteName: string; siteHeadline: string; siteSubtitle: string;
  defaultLang: string; defaultTheme: string; defaultAccent: string;
  allowRegistration: boolean; maintenance: boolean; sessionMinutes: number;
  minPasswordLength: number; demo: Record<string, string>; escrowEnabled?: boolean; mfaRequired?: boolean;
}
export interface VaultItem {
  id: string; title: string; username: string; password: string; url: string;
  notes: string; tags: string[]; folder: string; favorite: boolean;
  createdAt: string; updatedAt: string;
}
export interface SelectOption {
  value: string; label: string; group?: string; icon?: string;
  color?: string; description?: string; disabled?: boolean;
}

export type SharePermission = 'owner' | 'edit' | 'read';
export type ResourceType = 'book' | 'note';
export type NoteType = 'sticky' | 'memo' | 'script' | 'novel' | 'code' | 'meeting' | 'diary' | 'rich';

export interface BookAccount {
  id: string; name: string; icon: string;
  ownerId: string; ownerName?: string;
}
export interface BookCategory { id: string; name: string; icon: string }
export interface BookCategories { expense: BookCategory[]; income: BookCategory[] }
export interface BookItem {
  id: string; userId: string; name: string; icon: string; color: string;
  isDefault: boolean; permission: SharePermission; shared: boolean;
  ownerName: string; recordCount: number; shareCount: number;
  accounts?: BookAccount[]; categories?: BookCategories;
  deletingAt?: string | null;
  createdAt: string; updatedAt: string;
}
export interface LedgerItem {
  id: string; type: 'income' | 'expense' | 'transfer' | 'adjust'; amount: number; category: string;
  account: string; toAccount?: string; note: string; date: string; createdAt: string; updatedAt: string;
  accountId?: string; toAccountId?: string; categoryId?: string;
  bookId: string;
  userId?: string; createdBy?: string; creatorId?: string;
  creatorName?: string; creatorUsername?: string;
  updatedBy?: string; updaterName?: string; updaterUsername?: string;
}
export interface LedgerReportCompareItem { prev: number; delta: number; pct: number | null }
export interface LedgerReportCategory { name: string; value: number; pct: number }
export interface LedgerReportDaily { date: string; income: number; expense: number }
export interface LedgerReportAccount {
  key: string; name: string; ownerId: string; ownerName: string; icon: string;
  opening: number; income: number; expense: number; transfer: number; adjust: number; net: number;
}
export interface LedgerReportTop {
  id: string; date: string; category: string; account: string; note: string; amount: number;
}
export interface LedgerReport {
  month: string;
  range: { month: string; startDate: string; endDate: string; days: number };
  totals: { income: number; expense: number; net: number; count: number; transferIn: number; transferOut: number; adjust: number };
  balance: { opening: number; closing: number };
  compare: { income: LedgerReportCompareItem; expense: LedgerReportCompareItem; net: LedgerReportCompareItem };
  categories: { expense: LedgerReportCategory[]; income: LedgerReportCategory[] };
  daily: LedgerReportDaily[];
  accounts: LedgerReportAccount[];
  topExpenses: LedgerReportTop[];
  extremes: {
    maxExpenseDay: { date: string; value: number } | null;
    avgDailyExpense: number;
    activeDays: number;
  };
}
export interface NoteItem {
  id: string; title: string; body: string; color: string; pinned: boolean;
  tags: string[]; createdAt: string; updatedAt: string;
  noteType: NoteType; reminderAt: string | null; reminderDone: boolean;
  meta?: Record<string, any> | null;
  permission: SharePermission; ownerId: string; ownerName: string; shared: boolean;
}
export interface ShareItem {
  id: string; resourceType: ResourceType; resourceId: string; resourceName: string;
  ownerId: string; ownerName: string; sharedWith: string; username: string;
  displayName: string; avatarColor: string; avatar?: string; permission: SharePermission;
  status: 'pending' | 'accepted'; isFriend?: boolean; createdAt: string; updatedAt: string;
}
export type FriendRelationState = 'none' | 'accepted' | 'pending-in' | 'pending-out';
export interface FriendItem {
  id: string; username: string; displayName: string; avatarColor: string; avatar?: string;
  status?: 'active' | 'disabled';
  relation?: FriendRelationState;
  relationId?: string;
  createdAt?: string;
}
export interface FriendRelation {
  id: string; status: 'pending' | 'accepted'; direction: 'incoming' | 'outgoing';
  requesterId: string; addresseeId: string; user: FriendItem | null;
  createdAt: string; updatedAt: string;
}
export interface FriendsPayload {
  friends: FriendItem[]; incoming: FriendRelation[]; outgoing: FriendRelation[];
}
export interface AuditItem {
  id: string; userId: string | null; username: string; action: string; resource: string;
  detail: string; ip: string; ua: string; result: 'success' | 'failed'; createdAt: string;
}
export interface BackupItem {
  id: string; name: string; type: string; size: number; createdAt: string;
  users: number; counts: Record<string, number>; exists?: boolean;
}
export interface BackupPath {
  id: string;
  path: string;
  type: 'default' | 'custom';
  enabled: boolean;
  removable: boolean;
  writable?: boolean;
  readable?: boolean;
  device?: string;
  freeBytes?: number;
  error?: string;
}
export type BackupCandidateSource = 'authorized' | 'share' | 'mount' | 'env';
export interface BackupPathCandidate {
  id: string; path: string; source: BackupCandidateSource;
  device: string; exists: boolean; writable: boolean; readable: boolean;
  freeBytes: number; error: string; added: boolean;
}
export type BackupRedundancyLevel = 'redundant' | 'same-device' | 'single' | 'unavailable';
export interface BackupRedundancyStatus {
  level: BackupRedundancyLevel; message: string; devices: number;
  writableTargets: number; readOnlyTargets: number;
  targets: Array<{
    id: string; path: string; kind: 'default' | 'custom'; enabled: boolean;
    writable: boolean; readable: boolean; device: string; freeBytes: number; error: string;
  }>;
}
export interface BackupDiscovery {
  candidates: BackupPathCandidate[];
  restricted: boolean;
  status: BackupRedundancyStatus;
  defaultPath: string;
}
export interface SystemSettings {
  siteName: string; siteHeadline: string; siteSubtitle: string; defaultLang: string; defaultTheme: string;
  defaultAccent: string; allowRegistration: boolean; sessionMinutes: number;
  minPasswordLength: number; requireStrongPassword: boolean; auditRetentionDays: number;
  passwordExpireDays: number; passwordHistoryCount: number; ipAllowlist: string;
  loginFailCaptchaThreshold: number; maxConcurrentSessions: number; mfaRequired: boolean;
  loginAlertThreshold: number;
  backupEnabled: boolean; backupTime: string; backupKeep: number;
  backupPaths?: BackupPath[];
  lastAutoBackupDate?: string;
  escrowEnabled?: boolean; maintenance: boolean;
  version: string; installedAt: string;
}
export interface EscrowStatus {
  total: number;
  managed: number;
  unmanaged: number;
  onlineRecoverable: number;
}
export interface EscrowRepairResult {
  repaired: number;
  status: EscrowStatus;
}

export type NotificationType =
  | 'friend.request' | 'friend.accepted' | 'friend.declined' | 'friend.withdrawn' | 'friend.removed'
  | 'share.pending' | 'share.accepted' | 'share.rejected' | 'share.permission' | 'share.revoked' | 'share.left' | 'share.resourceDeleted'
  | 'book.deleting' | 'book.deleteCanceled'
  | 'record.created' | 'record.updated' | 'record.deleted'
  | 'note.reminder';
export interface NotificationItem {
  id: string; recipientId: string; actorId: string; actorName: string;
  type: NotificationType; resourceType: 'book' | 'note' | '';
  resourceId: string; resourceName: string;
  payload: Record<string, any>;
  count: number; createdAt: string; updatedAt: string; readAt: string | null;
  // 客户端合成、仅本地存在的通知（如备忘提醒），不落库、不调用服务端已读/删除接口
  clientOnly?: boolean;
}
export interface NotificationsPayload {
  items: NotificationItem[]; unread: number; total: number; filtered?: number;
}
