import { colorPrefs } from './state';
import { colors } from './instance';
import { Swatches } from './Swatches';
import { cc } from './strings';
import { toast } from '../../app/toast';

/** "Chat colour" block of the chat's background screen: local, applied at once (no Apply button), never sent. */
export function ChatColorSection({ chatId }: { chatId: string }) {
  const value = colorPrefs.value.chats[chatId] ?? '';
  return (
    <section data-testid="cc-chat">
      <h4 class="section">{cc('chatTitle')}</h4>
      <Swatches value={value} label={cc('chatTitle')} onPick={(id) => void colors.setChat(chatId, id).catch(() => toast(cc('saveFailed')))} />
      <p class="cc-hint muted">{cc('chatHint')}</p>
    </section>
  );
}
