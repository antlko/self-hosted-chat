// Spike: virtua (under preact/compat) vs the hand-rolled VirtualList on 10k variable-height rows. Not shipped.
import { render } from 'preact';
import { useState } from 'preact/hooks';
import { VList } from 'virtua';
import { VirtualList } from '../src/ui/VirtualList';

const impl = new URLSearchParams(location.search).get('impl') ?? 'mine';
const N = 10_000;
const mk = (i: number) => ({ id: i, text: `message ${i} ${'lorem ipsum dolor '.repeat(i % 9)}` });
const first = Array.from({ length: N }, (_, i) => mk(i + 1000));
let nextOlder = 999;

type Item = ReturnType<typeof mk>;
function hookPrepend(setItems: (f: (c: Item[]) => Item[]) => void) {
  (window as unknown as { prepend: () => void }).prepend = () => {
    const base = nextOlder;
    nextOlder -= 40;
    setItems((cur) => [...Array.from({ length: 40 }, (_, i) => mk(base - 39 + i)), ...cur]);
  };
}
function Mine() {
  const [items, setItems] = useState(first);
  hookPrepend(setItems);
  return <VirtualList items={items} keyOf={(x) => String(x.id)} estimate={56} initial="bottom" render={(x) => <div class="row">{x.text}</div>} />;
}
function Virtua() {
  const [items, setItems] = useState(first);
  hookPrepend(setItems);
  return (
    <div style={{ height: '100%' }}>
      <VList style={{ height: '100%' }} reverse shift>
        {items.map((x) => (
          <div key={x.id} class="row">
            {x.text}
          </div>
        ))}
      </VList>
    </div>
  );
}
render(impl === 'virtua' ? <Virtua /> : <Mine />, document.getElementById('app')!);
