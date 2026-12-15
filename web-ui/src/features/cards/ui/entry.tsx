/**
 * Eager entry of the checklist / poll / article UI (ADR-015): registers the three actions (paperclip menu and `/todo`, `/vote`, `/article`) and the
 * bubble kinds. Everything else (editors, cards, the Markdown renderer) is a lazy chunk behind these few lines.
 */
import { bubbleKinds } from '../../../ui/extensions';
import { registerAction } from '../../actions/registry';
import { lazyBubble } from '../../media/LazyBubble';

const Box = ({ h }: { h: number }) => <span class="ph-box" style={{ blockSize: `${h}px`, minInlineSize: '220px' }} />;
const todo = () => import('./TodoEditor');
const poll = () => import('./PollEditor');
const article = () => import('../../article/ArticleEditor');

registerAction({ id: 'todo', preload: () => void todo(), run: ({ chatId, args }) => void todo().then((m) => m.openTodoEditor(chatId, args.trim())) });
registerAction({ id: 'poll', preload: () => void poll(), run: ({ chatId, args }) => void poll().then((m) => m.openPollEditor(chatId, args.trim())) });
registerAction({ id: 'article', preload: () => void article(), run: ({ chatId, args }) => void article().then((m) => m.openArticleEditor(chatId, args.trim())) });

bubbleKinds.register('todo', lazyBubble('todo', () => import('./TodoCard').then((m) => m.TodoCard), () => <Box h={150} />));
bubbleKinds.register('poll', lazyBubble('poll', () => import('./PollCard').then((m) => m.PollCard), () => <Box h={170} />));
bubbleKinds.register('article', lazyBubble('article', () => import('../../article/ArticleBubble').then((m) => m.ArticleBubble), () => <Box h={200} />));
