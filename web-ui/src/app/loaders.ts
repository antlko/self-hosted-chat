/**
 * Stable, module-level loaders of the lazy screens (ui/Lazy.tsx and ui/motion.ts `prefetch` key their cache on the identity of the loader,
 * so an inline `() => import(...)` would re-load on every render). Keep every loader here, never inline at a call site.
 */
export const loadDrawer = () => import('../features/chats/Drawer');
export const loadNewChat = () => import('../features/chats/NewChat');
export const loadSettings = () => import('../features/settings/Settings');
export const loadProfileBg = () => import('../features/profilebg/ProfileBgScreen');
export const loadThemes = () => import('../features/themes/ThemesScreen');
export const loadArchive = () => import('../features/chats/ArchiveScreen');
export const loadFolders = () => import('../features/chats/FoldersScreen');
export const loadGroupInfo = () => import('../features/chats/GroupInfo');
export const loadInvite = () => import('../features/chats/InviteScreen');
export const loadWallpaperPicker = () => import('../features/wallpaper/Picker');
export const loadSafety = () => import('../features/messages/SafetyScreen');
export const loadInviteManager = () => import('../features/chats/InviteManager');
export const loadAdminScreen = () => import('../features/admin/AdminScreen');
