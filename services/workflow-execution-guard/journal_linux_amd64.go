//go:build linux && amd64

package guard

import (
	"bufio"
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"os"
	"strconv"
	"sync"
	"time"
)

const journalWaitTimeout = 250 * time.Millisecond

var errJournalReaderTimeout = errors.New("journal reader did not complete before timeout")

type journalStream struct {
	token     string
	stderr    *os.File
	done      chan struct{}
	closeOnce sync.Once
	waitOnce  sync.Once
	waitErr   error
	errMu     sync.Mutex
	err       error
}

func newJournalStream(token string, stderr *os.File) *journalStream {
	return &journalStream{token: token, stderr: stderr, done: make(chan struct{})}
}

func (stream *journalStream) setError(err error) {
	if err == nil {
		return
	}
	stream.errMu.Lock()
	if stream.err == nil {
		stream.err = err
	}
	stream.errMu.Unlock()
}

func (stream *journalStream) errorValue() error {
	stream.errMu.Lock()
	defer stream.errMu.Unlock()
	return stream.err
}

func (stream *journalStream) close() {
	stream.closeOnce.Do(func() {
		if stream.stderr != nil {
			_ = stream.stderr.Close()
		}
	})
}

func (stream *journalStream) run(signal func(Code), sendJournal func(int64) error) {
	defer stream.close()
	defer close(stream.done)
	reader := bufio.NewReaderSize(stream.stderr, 4096)
	expected := int64(1)
	for {
		line, terminated, err := readJournalLine(reader, stream.token)
		if err != nil {
			stream.fail(signal, guardError(CodeProtocolJournal, err))
			return
		}
		if line == nil {
			return
		}
		sequence, matched, markerErr := parseJournalMarker(line, stream.token)
		if !matched {
			// Child diagnostics are intentionally discarded. Only an exact
			// token-qualified marker belongs to this private stream.
			continue
		}
		if !terminated {
			markerErr = errors.New("journal marker was truncated before newline")
		}
		if markerErr != nil {
			stream.fail(signal, guardError(CodeProtocolJournal, markerErr))
			return
		}
		if sequence != expected {
			stream.fail(signal, guardError(CodeProtocolJournal, errors.New("journal sequence is not consecutive")))
			return
		}
		if sendJournal == nil {
			stream.fail(signal, guardError(CodeProtocolJournal, errors.New("journal writer unavailable")))
			return
		}
		if err := sendJournal(sequence); err != nil {
			stream.fail(signal, err)
			return
		}
		expected++
	}
}

func (stream *journalStream) fail(signal func(Code), err error) {
	stream.setError(err)
	signal(errorCode(err, CodeProtocolJournal))
}

func readJournalLine(reader *bufio.Reader, token string) ([]byte, bool, error) {
	trustedPrefix := []byte(journalMarkerPrefix + token)
	line := make([]byte, 0, len(trustedPrefix)+32)
	discarding := false
	for {
		part, err := reader.ReadSlice('\n')
		if err == nil {
			part = part[:len(part)-1]
		}
		if !discarding {
			for _, value := range part {
				index := len(line)
				if (index < len(trustedPrefix) && value != trustedPrefix[index]) ||
					(index == len(trustedPrefix) && value != ':') {
					// Arbitrarily long ordinary diagnostics use constant memory.
					// Never reinterpret an embedded marker later in that line.
					discarding = true
					line = line[:0]
					break
				}
				if index >= MaxFrameBytes {
					return nil, false, errFrameTooLarge
				}
				line = append(line, value)
			}
		}
		if err == nil {
			if discarding || len(line) < len(trustedPrefix) {
				discarding = false
				line = line[:0]
				continue
			}
			return line, true, nil
		}
		if errors.Is(err, bufio.ErrBufferFull) {
			continue
		}
		if errors.Is(err, io.EOF) {
			if discarding || len(line) < len(trustedPrefix) {
				return nil, false, nil
			}
			return line, false, nil
		}
		return nil, false, err
	}
}

const journalMarkerPrefix = "TAKOSERVER_WORKFLOW_JOURNAL:"

func parseJournalMarker(line []byte, token string) (int64, bool, error) {
	prefix := []byte(journalMarkerPrefix)
	if !bytes.HasPrefix(line, prefix) {
		return 0, false, nil
	}
	rest := line[len(prefix):]
	tokenEnd := bytes.IndexByte(rest, ':')
	if tokenEnd < 0 {
		if string(rest) == token {
			return 0, true, errors.New("journal marker sequence was truncated")
		}
		return 0, false, nil
	}
	if string(rest[:tokenEnd]) != token {
		return 0, false, nil
	}
	sequenceText := rest[tokenEnd+1:]
	sequence, err := parseSafeInteger(json.RawMessage(sequenceText))
	if err != nil || sequence <= 0 || strconv.FormatInt(sequence, 10) != string(sequenceText) {
		return 0, true, errors.New("journal marker sequence must be a positive safe integer")
	}
	return sequence, true, nil
}

func (stream *journalStream) wait() error {
	stream.waitOnce.Do(func() {
		select {
		case <-stream.done:
			stream.waitErr = stream.errorValue()
		case <-time.After(journalWaitTimeout):
			// A child or direct descendant retaining stderr can keep the pipe
			// open forever. Closing our read side bounds STOP latency; the
			// missing EOF remains a private protocol failure and can never
			// produce STOPACK.
			stream.close()
			stream.waitErr = guardError(CodeProtocolJournal, errJournalReaderTimeout)
			// Closing the descriptor normally releases the reader immediately.
			// Bound cleanup as well, retaining the original failed EOF proof.
			select {
			case <-stream.done:
			case <-time.After(journalWaitTimeout):
			}
		}
	})
	return stream.waitErr
}
