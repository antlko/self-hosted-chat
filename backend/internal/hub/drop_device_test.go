package hub

import "testing"

func TestDropUserExceptDevice(t *testing.T) {
	h := New()
	oldC, newC, other := NewClient("u", "old", 4, nil), NewClient("u", "new", 4, nil), NewClient("v", "x", 4, nil)
	for _, c := range []*Client{oldC, newC, other} {
		h.Register(c)
	}
	h.DropUserExceptDevice("u", "new")
	select {
	case <-oldC.Done():
	default:
		t.Fatal("old device connection kept")
	}
	for name, c := range map[string]*Client{"kept device": newC, "other user": other} {
		select {
		case <-c.Done():
			t.Fatalf("%s dropped", name)
		default:
		}
	}
}
