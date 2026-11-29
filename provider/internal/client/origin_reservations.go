package client

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"regexp"
	"strconv"
	"time"
)

const (
	originReservationFormat = "takoserver.worker-endpoint-origin-reservation.v1"
	originActivationFormat  = "takoserver.worker-endpoint-origin-reservation-activation.v1"
)

var revisionPattern = regexp.MustCompile(`^[1-9][0-9]{0,18}$`)

// ErrOriginReservationNotFound means no durable origin reservation exists for
// the exact reservation identity.
var ErrOriginReservationNotFound = errors.New("worker endpoint origin reservation not found")

// ErrReservationNotFound is kept as a descriptive alias for callers that do
// not need the WorkerEndpoint-specific name.
var ErrReservationNotFound = ErrOriginReservationNotFound

// WorkerEndpointOriginReservation is a closed, value-free reservation
// projection. Optional realized UIDs are present only after the corresponding
// lifecycle step has bound them.
type WorkerEndpointOriginReservation struct {
	ReservationID         string
	CanonicalPublicOrigin string
	Revision              string
	ExpiresAt             time.Time
	Status                string
	Space                 string
	WorkerName            string
	EndpointName          string
	WorkerResourceUID     string
	EndpointResourceUID   string
}

// OriginReservation is the concise name for a WorkerEndpoint origin
// reservation projection.
type OriginReservation = WorkerEndpointOriginReservation

// WorkerEndpointOriginActivation is the closed activation projection returned
// after binding an exact Takoform WorkerEndpoint resource to a reservation.
type WorkerEndpointOriginActivation struct {
	ReservationID         string
	CanonicalPublicOrigin string
	Revision              string
	ExpiresAt             time.Time
	Status                string
	Space                 string
	WorkerName            string
	EndpointName          string
	WorkerResourceUID     string
	EndpointResourceUID   string
}

// OriginActivation is the concise name for an endpoint-origin activation
// projection.
type OriginActivation = WorkerEndpointOriginActivation

type originReservationTarget struct {
	Space        string `json:"space"`
	WorkerName   string `json:"workerName"`
	EndpointName string `json:"endpointName"`
}

type originReservationResponse struct {
	Format                string                  `json:"format"`
	ReservationID         string                  `json:"reservationId"`
	CanonicalPublicOrigin string                  `json:"canonicalPublicOrigin"`
	Revision              string                  `json:"revision"`
	ExpiresAt             time.Time               `json:"expiresAt"`
	Target                originReservationTarget `json:"target"`
	Status                string                  `json:"status"`
	WorkerResourceUID     *string                 `json:"workerResourceUid"`
	EndpointResourceUID   *string                 `json:"endpointResourceUid"`
}

type originActivationRequest struct {
	Format              string `json:"format"`
	EndpointResourceUID string `json:"endpointResourceUid"`
}

// GetWorkerEndpointOriginReservation reads the closed reservation projection
// that is the authority for canonicalPublicOrigin.
func (c *Client) GetWorkerEndpointOriginReservation(ctx context.Context, reservationID string) (WorkerEndpointOriginReservation, error) {
	if !opaqueIDPattern.MatchString(reservationID) {
		return WorkerEndpointOriginReservation{}, errors.New("worker endpoint origin reservation identity is invalid")
	}
	// Origin reservations are organization-scoped by the API key, not by a
	// caller-controlled path segment. Keeping the organization out of the URL
	// prevents cross-organization path confusion and matches Takoserver's
	// root-scoped reservation route.
	target := c.endpoint.JoinPath("v1", "worker-endpoint-origin-reservations", reservationID)
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, target.String(), nil)
	if err != nil {
		return WorkerEndpointOriginReservation{}, errors.New("worker endpoint origin reservation read request cannot be created")
	}
	setJSONHeaders(request, c.token)
	response, err := c.httpClient.Do(request)
	if err != nil {
		return WorkerEndpointOriginReservation{}, errors.New("Takoserver worker endpoint origin reservation read failed")
	}
	defer response.Body.Close()
	if response.StatusCode == http.StatusNotFound {
		drainResponse(response.Body)
		return WorkerEndpointOriginReservation{}, ErrOriginReservationNotFound
	}
	if response.StatusCode != http.StatusOK {
		drainResponse(response.Body)
		return WorkerEndpointOriginReservation{}, fmt.Errorf("Takoserver worker endpoint origin reservation read returned HTTP %d", response.StatusCode)
	}
	wire, err := decodeOriginReservation(response.Body)
	if err != nil {
		return WorkerEndpointOriginReservation{}, err
	}
	if err := validateOriginReservationProjection(wire, reservationID); err != nil {
		return WorkerEndpointOriginReservation{}, err
	}
	return originReservationFromWire(wire), nil
}

// GetOriginReservation is a short alias for callers that already operate on
// the reservation abstraction.
func (c *Client) GetOriginReservation(ctx context.Context, reservationID string) (WorkerEndpointOriginReservation, error) {
	return c.GetWorkerEndpointOriginReservation(ctx, reservationID)
}

// GetWorkerEndpointOriginReservationProjection is an explicit projection
// alias useful to callers that want to distinguish the read from a future
// reservation mutation.
func (c *Client) GetWorkerEndpointOriginReservationProjection(ctx context.Context, reservationID string) (WorkerEndpointOriginReservation, error) {
	return c.GetWorkerEndpointOriginReservation(ctx, reservationID)
}

// PutWorkerEndpointOriginActivation activates one exact endpoint binding. A
// repeated PUT with the same reservation and endpoint is safe after lost
// acknowledgement because the server operation is idempotent.
func (c *Client) PutWorkerEndpointOriginActivation(ctx context.Context, reservationID, endpointResourceUID string) (WorkerEndpointOriginActivation, error) {
	if err := validateActivationIdentity(reservationID, endpointResourceUID); err != nil {
		return WorkerEndpointOriginActivation{}, err
	}
	body, err := json.Marshal(originActivationRequest{Format: originActivationFormat, EndpointResourceUID: endpointResourceUID})
	if err != nil {
		return WorkerEndpointOriginActivation{}, errors.New("worker endpoint origin activation request cannot be encoded")
	}
	target := c.endpoint.JoinPath("v1", "worker-endpoint-origin-reservations", reservationID, "activation")
	request, err := http.NewRequestWithContext(ctx, http.MethodPut, target.String(), bytes.NewReader(body))
	if err != nil {
		return WorkerEndpointOriginActivation{}, errors.New("worker endpoint origin activation request cannot be created")
	}
	setJSONHeaders(request, c.token)
	response, err := c.httpClient.Do(request)
	if err != nil {
		return WorkerEndpointOriginActivation{}, errors.New("Takoserver worker endpoint origin activation request failed")
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK && response.StatusCode != http.StatusCreated {
		drainResponse(response.Body)
		return WorkerEndpointOriginActivation{}, fmt.Errorf("Takoserver worker endpoint origin activation returned HTTP %d", response.StatusCode)
	}
	wire, err := decodeOriginReservation(response.Body)
	if err != nil {
		return WorkerEndpointOriginActivation{}, err
	}
	if wire.ReservationID != reservationID || wire.Status != "activated" || optionalString(wire.EndpointResourceUID) != endpointResourceUID {
		return WorkerEndpointOriginActivation{}, errors.New("Takoserver worker endpoint origin activation returned mismatched identity or state")
	}
	if err := validateOriginReservationProjection(wire, reservationID); err != nil {
		return WorkerEndpointOriginActivation{}, err
	}
	return originActivationFromWire(wire), nil
}

// ActivateWorkerEndpointOrigin is an alias that emphasizes the resource
// operation rather than the HTTP verb.
func (c *Client) ActivateWorkerEndpointOrigin(ctx context.Context, reservationID, endpointResourceUID string) (WorkerEndpointOriginActivation, error) {
	return c.PutWorkerEndpointOriginActivation(ctx, reservationID, endpointResourceUID)
}

// ActivateWorkerEndpointOriginReservation is an alias for the idempotent
// reservation activation operation.
func (c *Client) ActivateWorkerEndpointOriginReservation(ctx context.Context, reservationID, endpointResourceUID string) (WorkerEndpointOriginActivation, error) {
	return c.PutWorkerEndpointOriginActivation(ctx, reservationID, endpointResourceUID)
}

// DeleteWorkerEndpointOriginActivation deactivates one exact endpoint binding.
// The body repeats endpointResourceUid so a stale destroy cannot detach a
// replacement endpoint. Missing reservations are already at the desired state.
func (c *Client) DeleteWorkerEndpointOriginActivation(ctx context.Context, reservationID, endpointResourceUID string) error {
	if err := validateActivationIdentity(reservationID, endpointResourceUID); err != nil {
		return err
	}
	body, err := json.Marshal(originActivationRequest{Format: originActivationFormat, EndpointResourceUID: endpointResourceUID})
	if err != nil {
		return errors.New("worker endpoint origin activation revoke request cannot be encoded")
	}
	target := c.endpoint.JoinPath("v1", "worker-endpoint-origin-reservations", reservationID, "activation")
	request, err := http.NewRequestWithContext(ctx, http.MethodDelete, target.String(), bytes.NewReader(body))
	if err != nil {
		return errors.New("worker endpoint origin activation revoke request cannot be created")
	}
	setJSONHeaders(request, c.token)
	response, err := c.httpClient.Do(request)
	if err != nil {
		return errors.New("Takoserver worker endpoint origin activation revoke failed")
	}
	defer response.Body.Close()
	if response.StatusCode == http.StatusNotFound {
		drainResponse(response.Body)
		return nil
	}
	if response.StatusCode == http.StatusOK {
		wire, decodeErr := decodeOriginReservation(response.Body)
		if decodeErr != nil {
			return decodeErr
		}
		if err := validateOriginReservationProjection(wire, reservationID); err != nil {
			return err
		}
		if wire.Status != "bound" || wire.EndpointResourceUID == nil || optionalString(wire.EndpointResourceUID) != endpointResourceUID {
			return errors.New("Takoserver worker endpoint origin deactivation returned mismatched identity or state")
		}
		return nil
	}
	drainResponse(response.Body)
	return fmt.Errorf("Takoserver worker endpoint origin activation revoke returned HTTP %d", response.StatusCode)
}

// DeleteOriginActivation is an alias for the exact deactivation operation.
func (c *Client) DeleteOriginActivation(ctx context.Context, reservationID, endpointResourceUID string) error {
	return c.DeleteWorkerEndpointOriginActivation(ctx, reservationID, endpointResourceUID)
}

func decodeOriginReservation(reader io.Reader) (originReservationResponse, error) {
	raw, err := io.ReadAll(io.LimitReader(reader, maxResponseBytes+1))
	if err != nil {
		return originReservationResponse{}, errors.New("Takoserver worker endpoint origin reservation returned an invalid response")
	}
	if len(raw) > maxResponseBytes {
		return originReservationResponse{}, errors.New("Takoserver worker endpoint origin reservation response is too large")
	}
	if err := rejectDuplicateResponseJSONKeys(raw); err != nil {
		return originReservationResponse{}, err
	}
	var wire originReservationResponse
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&wire); err != nil {
		return originReservationResponse{}, errors.New("Takoserver worker endpoint origin reservation returned an invalid response")
	}
	if err := requireEOF(decoder); err != nil {
		return originReservationResponse{}, err
	}
	if wire.Format != originReservationFormat {
		return originReservationResponse{}, errors.New("Takoserver worker endpoint origin reservation returned an unsupported format")
	}
	return wire, nil
}

func validateOriginReservationProjection(wire originReservationResponse, reservationID string) error {
	if wire.ReservationID != reservationID || wire.ExpiresAt.IsZero() || !validOriginReservationStatus(wire.Status) || !validRevision(wire.Revision) {
		return errors.New("Takoserver worker endpoint origin reservation returned mismatched identity or state")
	}
	if !targetNamePattern.MatchString(wire.Target.Space) || !targetNamePattern.MatchString(wire.Target.WorkerName) || !targetNamePattern.MatchString(wire.Target.EndpointName) {
		return errors.New("Takoserver worker endpoint origin reservation returned an incomplete projection")
	}
	if err := validateCanonicalOrigin(wire.CanonicalPublicOrigin); err != nil {
		return errors.New("Takoserver worker endpoint origin reservation returned a non-canonical origin")
	}
	if wire.WorkerResourceUID != nil && !opaqueIDPattern.MatchString(*wire.WorkerResourceUID) {
		return errors.New("Takoserver worker endpoint origin reservation returned an invalid worker resource identity")
	}
	if wire.EndpointResourceUID != nil && !opaqueIDPattern.MatchString(*wire.EndpointResourceUID) {
		return errors.New("Takoserver worker endpoint origin reservation returned an invalid endpoint resource identity")
	}
	if (wire.Status == "bound" || wire.Status == "activated") && optionalString(wire.WorkerResourceUID) == "" {
		return errors.New("Takoserver worker endpoint origin reservation returned an incomplete projection")
	}
	if wire.Status == "activated" && optionalString(wire.EndpointResourceUID) == "" {
		return errors.New("Takoserver worker endpoint origin reservation returned an incomplete projection")
	}
	return nil
}

func validRevision(value string) bool {
	if !revisionPattern.MatchString(value) {
		return false
	}
	revision, err := strconv.ParseUint(value, 10, 63)
	return err == nil && revision > 0
}

func originReservationFromWire(wire originReservationResponse) WorkerEndpointOriginReservation {
	return WorkerEndpointOriginReservation{
		ReservationID:         wire.ReservationID,
		CanonicalPublicOrigin: wire.CanonicalPublicOrigin,
		Revision:              wire.Revision,
		ExpiresAt:             wire.ExpiresAt,
		Status:                wire.Status,
		Space:                 wire.Target.Space,
		WorkerName:            wire.Target.WorkerName,
		EndpointName:          wire.Target.EndpointName,
		WorkerResourceUID:     optionalString(wire.WorkerResourceUID),
		EndpointResourceUID:   optionalString(wire.EndpointResourceUID),
	}
}

func originActivationFromWire(wire originReservationResponse) WorkerEndpointOriginActivation {
	return WorkerEndpointOriginActivation{
		ReservationID:         wire.ReservationID,
		CanonicalPublicOrigin: wire.CanonicalPublicOrigin,
		Revision:              wire.Revision,
		ExpiresAt:             wire.ExpiresAt,
		Status:                wire.Status,
		Space:                 wire.Target.Space,
		WorkerName:            wire.Target.WorkerName,
		EndpointName:          wire.Target.EndpointName,
		WorkerResourceUID:     optionalString(wire.WorkerResourceUID),
		EndpointResourceUID:   optionalString(wire.EndpointResourceUID),
	}
}

func optionalString(value *string) string {
	if value == nil {
		return ""
	}
	return *value
}

func validOriginReservationStatus(status string) bool {
	switch status {
	case "prepared", "bound", "activated":
		return true
	default:
		return false
	}
}

func validateActivationIdentity(reservationID, endpointResourceUID string) error {
	if !opaqueIDPattern.MatchString(reservationID) {
		return errors.New("worker endpoint origin reservation identity is invalid")
	}
	if !opaqueIDPattern.MatchString(endpointResourceUID) {
		return errors.New("worker endpoint resource identity is invalid")
	}
	return nil
}
