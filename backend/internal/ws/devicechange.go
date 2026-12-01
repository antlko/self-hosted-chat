package ws

import (
	"context"
	"log/slog"
)

// NotifyDeviceChanged is called after a device rebind (docs/PROTOCOL.md "Continuity links"): it closes the sockets of the user's
// retired device(s) and re-sends the EXISTING chat_state frame (now carrying the new device and the `links`) for every chat of
// the user to that chat's ONLINE co-members, not to the user. No new frame type and no new member op: old clients treat it as
// the ordinary state they already get on hello. Offline members receive it on their next hello. It never triggers Web Push.
func (h *Handler) NotifyDeviceChanged(ctx context.Context, userID string) {
	st, hb := h.o.Store, h.o.Hub
	if dev, err := st.DeviceOfUser(ctx, userID); err == nil {
		hb.DropUserExceptDevice(userID, dev)
	}
	cms, err := st.CoMembers(ctx, userID)
	if err != nil {
		slog.Error("device change notify", "err", err)
		return
	}
	for _, m := range cms {
		if hb.Online(m.UserID) == 0 {
			continue
		}
		cs, err := st.ChatStateFor(ctx, m.ChatID, m.UserID)
		if err != nil {
			continue // left meanwhile: nothing to tell
		}
		hb.SendLive(m.UserID, ChatStateFrame(cs))
	}
}
