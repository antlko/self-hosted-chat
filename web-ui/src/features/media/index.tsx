/**
 * Media (S5): photos, files, voice messages. Registers into the UI slots; everything heavy is a lazy chunk.
 * Design and limits: docs/MEDIA.md.
 */
import { bubbleKinds, composerLeft, composerRight } from '../../ui/extensions';
import './media.css';
import './blobDelete';
import './purge';
import { Attach } from './Attach';
import { PhotoPlaceholder } from './PhotoGrid';
import { lazyBubble } from './LazyBubble';
import { Mic } from './Mic';

const Fixed = ({ h }: { h: number }) => <span class="ph-box" style={{ blockSize: `${h}px` }} />;

composerLeft.register('media.attach', 10, Attach);
composerRight.register('media.mic', 10, Mic);
bubbleKinds.register('photo', lazyBubble('photo', () => import('./PhotoBubble').then((m) => m.PhotoBubble), PhotoPlaceholder));
bubbleKinds.register('file', lazyBubble('file', () => import('./FileBubble').then((m) => m.FileBubble), () => <Fixed h={48} />));
bubbleKinds.register('voice', lazyBubble('voice', () => import('./VoiceBubble').then((m) => m.VoiceBubble), () => <Fixed h={62} />));
bubbleKinds.register('vnote', lazyBubble('vnote', () => import('./VnoteBubble').then((m) => m.VnoteBubble), () => <Fixed h={240} />));
