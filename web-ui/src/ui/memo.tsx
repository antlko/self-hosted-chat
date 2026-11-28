import { Component, type ComponentType, type FunctionComponent } from 'preact';

/** preact/compat-free `memo`: re-render only when `eq(prevProps, nextProps)` is false. */
export function memo<P extends object>(C: FunctionComponent<P>, eq: (a: Readonly<P>, b: Readonly<P>) => boolean): ComponentType<P> {
  class Memo extends Component<P> {
    shouldComponentUpdate(next: Readonly<P>): boolean {
      return !eq(this.props, next);
    }
    render() {
      return <C {...(this.props as P)} />;
    }
  }
  return Memo as unknown as ComponentType<P>;
}
