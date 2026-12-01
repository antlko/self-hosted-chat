package e2eref

import (
	"crypto/ecdsa"
	"encoding/binary"
)

// Continuity links (docs/PROTOCOL.md "Continuity links"). Independent reference implementation of the byte layouts.

const (
	LinkKindMove     byte = 0x01
	LinkKindRecovery byte = 0x02
	LinkLen               = 123
	RKALen                = 106
)

func u64(v uint64) []byte { b := make([]byte, 8); binary.BigEndian.PutUint64(b, v); return b }

// LinkBytes = 0x01 || kind || userId(16) || oldDeviceId(16) || newDeviceId(16) || IK_new(65) || ts(u64 ms).
func LinkBytes(kind byte, userID, oldDev, newDev, ikNew []byte, ts uint64) ([]byte, error) {
	if len(userID) != 16 || len(oldDev) != 16 || len(newDev) != 16 || len(ikNew) != 65 || (kind != LinkKindMove && kind != LinkKindRecovery) {
		return nil, ErrFormat
	}
	return cat([]byte{1, kind}, userID, oldDev, newDev, ikNew, u64(ts)), nil
}

// RKABytes = 0x01 || userId(16) || deviceId(16) || RK_pub(65) || ts(u64 ms).
func RKABytes(userID, deviceID, rkPub []byte, ts uint64) ([]byte, error) {
	if len(userID) != 16 || len(deviceID) != 16 || len(rkPub) != 65 {
		return nil, ErrFormat
	}
	return cat([]byte{1}, userID, deviceID, rkPub, u64(ts)), nil
}

// SignLink = Sign(k, "cont-v1" || link). k is IK_old (move) or RK (recovery).
func SignLink(k *ecdsa.PrivateKey, link []byte) ([]byte, error) {
	return Sign(k, cat([]byte("cont-v1"), link))
}

// SignRKA = Sign(IK, "rk-v1" || rka).
func SignRKA(ik *ecdsa.PrivateKey, rka []byte) ([]byte, error) {
	return Sign(ik, cat([]byte("rk-v1"), rka))
}

// VerifyMoveLink checks length, version, kind byte and the signature under the old identity key.
func VerifyMoveLink(oldIK, link, sig []byte) error {
	if len(link) != LinkLen || link[0] != 1 || link[1] != LinkKindMove {
		return ErrFormat
	}
	if !Verify(oldIK, cat([]byte("cont-v1"), link), sig) {
		return ErrAuth
	}
	return nil
}

// VerifyRecoveryLink checks the attestation (signed by attestIK of attestDev, same user) and the link under the attested RK.
func VerifyRecoveryLink(attestIK, attestDev, link, sig, rka, rkaSig []byte) error {
	if len(link) != LinkLen || link[0] != 1 || link[1] != LinkKindRecovery || len(rka) != RKALen || rka[0] != 1 {
		return ErrFormat
	}
	if string(rka[1:17]) != string(link[2:18]) || string(rka[17:33]) != string(attestDev) {
		return ErrFormat
	}
	if !Verify(attestIK, cat([]byte("rk-v1"), rka), rkaSig) {
		return ErrAuth
	}
	if !Verify(rka[33:98], cat([]byte("cont-v1"), link), sig) {
		return ErrAuth
	}
	return nil
}
