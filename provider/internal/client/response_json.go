package client

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
)

const (
	maxResponseBytes     = 64 * 1024
	maxResponseJSONDepth = 64
)

func decodeResponseJSON(reader io.Reader, target any, responseName string) error {
	raw, err := io.ReadAll(io.LimitReader(reader, maxResponseBytes+1))
	if err != nil {
		return errors.New(responseName + " returned an invalid response")
	}
	if len(raw) > maxResponseBytes {
		return errors.New(responseName + " response is too large")
	}
	if err := rejectDuplicateResponseJSONKeys(raw); err != nil {
		return err
	}
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(target); err != nil {
		return errors.New(responseName + " returned an invalid response")
	}
	return requireEOF(decoder)
}

func requireEOF(decoder *json.Decoder) error {
	var extra any
	if err := decoder.Decode(&extra); !errors.Is(err, io.EOF) {
		return errors.New("Takoserver response contains trailing JSON")
	}
	return nil
}

var errDuplicateResponseJSONKey = errors.New("duplicate response object member")

func rejectDuplicateResponseJSONKeys(raw []byte) error {
	decoder := json.NewDecoder(bytes.NewReader(raw))
	var walk func(int) error
	walk = func(depth int) error {
		token, err := decoder.Token()
		if err != nil {
			return err
		}
		switch delimiter := token.(type) {
		case json.Delim:
			switch delimiter {
			case '{':
				if depth >= maxResponseJSONDepth {
					return errors.New("response JSON nesting is too deep")
				}
				seen := make(map[string]struct{})
				for decoder.More() {
					key, err := decoder.Token()
					if err != nil {
						return err
					}
					name, ok := key.(string)
					if !ok {
						return errors.New("response object member name is not a string")
					}
					if _, exists := seen[name]; exists {
						return errDuplicateResponseJSONKey
					}
					seen[name] = struct{}{}
					if err := walk(depth + 1); err != nil {
						return err
					}
				}
				_, err = decoder.Token()
				return err
			case '[':
				if depth >= maxResponseJSONDepth {
					return errors.New("response JSON nesting is too deep")
				}
				for decoder.More() {
					if err := walk(depth + 1); err != nil {
						return err
					}
				}
				_, err = decoder.Token()
				return err
			default:
				return errors.New("response contains an invalid JSON delimiter")
			}
		default:
			return nil
		}
	}
	if err := walk(0); err != nil {
		if errors.Is(err, errDuplicateResponseJSONKey) {
			return errors.New("Takoserver response contains duplicate JSON fields")
		}
		return errors.New("Takoserver response returned an invalid JSON shape")
	}
	return nil
}
