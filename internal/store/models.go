package store

import (
	"errors"
	"time"
)

// Sentinel errors returned by the store. Handlers translate these into HTTP
// responses rather than matching on driver error strings.
var (
	ErrNotFound      = errors.New("not found")
	ErrConflict      = errors.New("conflict")
	ErrSetupRequired = errors.New("setup required")
)

type Role string

const (
	RoleAdmin Role = "admin"
	RoleUser  Role = "user"
)

type Access string

const (
	AccessOwner   Access = "owner"
	AccessGranted Access = "granted"
	AccessAdmin   Access = "admin"
)

type User struct {
	ID          string `json:"id"`
	Username    string `json:"username"`
	DisplayName string `json:"displayName"`
	// PasswordHash is empty for passwordless accounts.
	PasswordHash string    `json:"-"`
	HasPassword  bool      `json:"hasPassword"`
	Role         Role      `json:"role"`
	Active       bool      `json:"active"`
	CreatedAt    time.Time `json:"createdAt"`
	UpdatedAt    time.Time `json:"updatedAt"`
}

// AdminUser augments a user with data shown only to administrators.
type AdminUser struct {
	User
	ConnectionCount int        `json:"connectionCount"`
	LastActiveAt    *time.Time `json:"lastActiveAt,omitempty"`
}

type Session struct {
	TokenHash  string
	UserID     string
	CreatedAt  time.Time
	LastSeenAt time.Time
	ExpiresAt  time.Time
	UserAgent  string
	IP         string
}

type Connection struct {
	ID        string    `json:"id"`
	Name      string    `json:"name"`
	Type      string    `json:"type"`
	Host      string    `json:"host"`
	Port      int       `json:"port"`
	Database  string    `json:"database"`
	Username  string    `json:"username"`
	Secret    string    `json:"-"`
	Options   string    `json:"options"`
	OwnerID   string    `json:"ownerId"`
	CreatedAt time.Time `json:"createdAt"`
	UpdatedAt time.Time `json:"updatedAt"`
}

type ConnectionListItem struct {
	Connection
	Access        Access `json:"access"`
	OwnerUsername string `json:"-"`
	OwnerName     string `json:"-"`
	GrantCount    int    `json:"-"`
}

type Grant struct {
	ConnectionID  string    `json:"-"`
	UserID        string    `json:"userId"`
	Username      string    `json:"username"`
	DisplayName   string    `json:"displayName"`
	GrantedBy     string    `json:"-"`
	GrantedByName string    `json:"grantedByName,omitempty"`
	CreatedAt     time.Time `json:"createdAt"`
}

type HistoryStatus string

const (
	HistorySuccess  HistoryStatus = "success"
	HistoryError    HistoryStatus = "error"
	HistoryCanceled HistoryStatus = "canceled"
)

type HistoryEntry struct {
	ID             string        `json:"id"`
	UserID         string        `json:"-"`
	ConnectionID   *string       `json:"connectionId,omitempty"`
	ConnectionName string        `json:"connectionName"`
	SourceType     string        `json:"sourceType"`
	Database       string        `json:"database,omitempty"`
	Statement      string        `json:"statement"`
	Status         HistoryStatus `json:"status"`
	Error          string        `json:"error,omitempty"`
	RowCount       int64         `json:"rowCount"`
	DurationMs     int64         `json:"durationMs"`
	RequestID      string        `json:"requestId,omitempty"`
	CreatedAt      time.Time     `json:"createdAt"`
}

type AuditEvent struct {
	ID         string    `json:"id"`
	ActorID    string    `json:"-"`
	ActorName  string    `json:"actorName"`
	Action     string    `json:"action"`
	TargetType string    `json:"targetType,omitempty"`
	TargetID   string    `json:"targetId,omitempty"`
	TargetName string    `json:"targetName,omitempty"`
	Detail     string    `json:"-"`
	IP         string    `json:"ip,omitempty"`
	RequestID  string    `json:"requestId,omitempty"`
	CreatedAt  time.Time `json:"createdAt"`
}
