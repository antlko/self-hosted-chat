import { createRegistry } from '../../ui/slots';

/** Extra Settings sections (S8 notifications, install). Components render null when they do not apply. */
export const settingsItems = createRegistry<object>();
