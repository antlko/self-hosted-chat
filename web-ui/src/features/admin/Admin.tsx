import { Registration } from './Registration';
import { Users } from './Users';

/** Legacy inline block (Settings used to embed it). The full screen is AdminScreen at /settings/admin; this stays so the old import keeps working. */
export function Admin() {
  return (
    <>
      <Registration />
      <Users />
    </>
  );
}
