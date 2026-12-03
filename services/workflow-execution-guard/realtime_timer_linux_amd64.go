//go:build linux && amd64

package guard

import (
	"encoding/binary"
	"errors"
	"io"
	"os"
	"sync"
	"syscall"
	"time"
	"unsafe"
)

const (
	clockRealtime       = 0
	tfdNonblock         = 0x800
	tfdCloexec          = 0x80000
	tfdTimerAbstime     = 1
	tfdTimerCancelOnSet = 2
)

var (
	errClockChanged = errors.New("realtime clock changed")
	errTimerClosed  = errors.New("realtime timer closed")
)

type timerfdSpec struct {
	interval syscall.Timespec
	value    syscall.Timespec
}

type realtimeTimer struct {
	mu     sync.Mutex
	fd     uintptr
	file   *os.File
	closed bool
}

func newArmedRealtimeTimer(untilMS int64) (*realtimeTimer, error) {
	fd, _, errno := syscall.Syscall(syscall.SYS_TIMERFD_CREATE, uintptr(clockRealtime), uintptr(tfdCloexec|tfdNonblock), 0)
	if errno != 0 {
		return nil, errno
	}
	timer := &realtimeTimer{fd: fd, file: os.NewFile(fd, "workflow-execution-lease")}
	if err := timer.arm(untilMS); err != nil {
		_ = timer.close()
		return nil, err
	}
	return timer, nil
}

func (timer *realtimeTimer) arm(untilMS int64) error {
	seconds := untilMS / 1000
	nanoseconds := (untilMS % 1000) * int64(time.Millisecond)
	spec := timerfdSpec{value: syscall.Timespec{Sec: seconds, Nsec: nanoseconds}}
	timer.mu.Lock()
	defer timer.mu.Unlock()
	if timer.closed || timer.file == nil {
		return errTimerClosed
	}
	_, _, errno := syscall.Syscall6(
		syscall.SYS_TIMERFD_SETTIME,
		timer.fd,
		uintptr(tfdTimerAbstime|tfdTimerCancelOnSet),
		uintptr(unsafe.Pointer(&spec)),
		0,
		0,
		0,
	)
	if errno != 0 {
		if errors.Is(errno, syscall.ECANCELED) {
			return errClockChanged
		}
		return errno
	}
	return nil
}

func (timer *realtimeTimer) wait() error {
	timer.mu.Lock()
	file := timer.file
	closed := timer.closed
	timer.mu.Unlock()
	if closed || file == nil {
		return errTimerClosed
	}
	var expirations [8]byte
	for {
		_, err := io.ReadFull(file, expirations[:])
		if errors.Is(err, syscall.EINTR) {
			continue
		}
		if err != nil {
			if errors.Is(err, syscall.ECANCELED) {
				return errClockChanged
			}
			if errors.Is(err, os.ErrClosed) {
				return errTimerClosed
			}
			return err
		}
		_ = binary.LittleEndian.Uint64(expirations[:])
		return nil
	}
}

func (timer *realtimeTimer) close() error {
	timer.mu.Lock()
	if timer.closed {
		timer.mu.Unlock()
		return nil
	}
	timer.closed = true
	file := timer.file
	timer.fd = 0
	timer.file = nil
	timer.mu.Unlock()
	if file == nil {
		return nil
	}
	return file.Close()
}
