import type {Message} from '../i18n-core';
export const unsavedDraftMessages: Record<string, Message> = {
  'unsavedDraft.title': {en: 'Unsaved changes', 'zh-CN': '尚未保存的修改'},
  'unsavedDraft.description': {en: 'Apply the current draft before closing, discard it, or keep editing.', 'zh-CN': '关闭前可应用当前草稿、放弃修改，或继续编辑。'},
  'unsavedDraft.apply': {en: 'Apply and close', 'zh-CN': '应用并关闭'},
  'unsavedDraft.discard': {en: 'Discard changes', 'zh-CN': '放弃修改'},
  'unsavedDraft.keep': {en: 'Keep editing', 'zh-CN': '继续编辑'},
  'unsavedDraft.applying': {en: 'Applying changes…', 'zh-CN': '正在应用修改…'},
  'unsavedDraft.failed': {en: 'Changes were not applied. Your draft is retained; keep editing to review it or try again.', 'zh-CN': '修改未能应用。草稿已保留；可继续编辑检查内容，或重试。'},
};
