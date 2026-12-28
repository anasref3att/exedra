package main

// A message can carry a file: a photo, a voice note, a document. The bytes are
// kept on the relay's own disk, one directory per upload, and served back only
// to the account that sent them. A public URL would hand his material to anyone
// with the link, and the room has no login, so every read is checked.

import (
	"bufio"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"mime"
	"net/http"
	"net/url"
	"os"
	"path"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

const (
	// one file
	maxFileBytes = 40 << 20
	// everything carried by one message
	maxMessageBytes = 40 << 20
	// how many files one message can carry
	maxFilesPerMessage = 6
	// how long a file stays fetchable: a day, then the bytes go. A relay can
	// shorten it for a test run with EXEDRA_FILE_TTL, never lengthen it by
	// accident: the default is the promise.
	defaultFileTTL = 24 * time.Hour
)

// Attachment is one file a message carries. ID and Name are enough to fetch it:
// GET /api/files/<id>/<name> with the account's own key.
type Attachment struct {
	ID   string `json:"id"`
	Name string `json:"name"`
	Mime string `json:"mime"`
	Size int64  `json:"size"`
	// Kind says which tag fits: image, audio, video, file.
	Kind string `json:"kind"`
	// URL is the way back to the bytes, relative to the relay. The inbox makes
	// it absolute, so an agent can fetch it without guessing the host.
	URL string `json:"url"`
	// Owner is the account the file belongs to. Never sent: it is the scope
	// every read is checked against.
	Owner   string `json:"-"`
	Path    string `json:"-"`
	Created string `json:"created,omitempty"`
	// Expires is when the bytes go. After that the message stays and the
	// attachment reads as expired rather than as a broken link.
	Expires string `json:"expires,omitempty"`
	Expired bool   `json:"expired,omitempty"`
}

// FileStore is every file on the relay, indexed by id, kept beside the room.
type FileStore struct {
	mu    sync.Mutex
	dir   string
	path  string
	items map[string]*Attachment
}

// fileTTL is how long an upload stays fetchable.
func fileTTL() time.Duration {
	if v := strings.TrimSpace(os.Getenv("EXEDRA_FILE_TTL")); v != "" {
		if d, err := time.ParseDuration(v); err == nil && d > 0 {
			return d
		}
	}
	return defaultFileTTL
}

func newFileStore(dir string) (*FileStore, error) {
	s := &FileStore{
		dir:   filepath.Join(dir, "files"),
		path:  filepath.Join(dir, "files.json"),
		items: map[string]*Attachment{},
	}
	if err := os.MkdirAll(s.dir, 0o755); err != nil {
		return nil, err
	}
	if b, err := os.ReadFile(s.path); err == nil {
		var stored map[string]fileRecord
		if err := json.Unmarshal(b, &stored); err != nil {
			return nil, err
		}
		for id, rec := range stored {
			a := rec.Attachment
			if a == nil || a.ID == "" {
				continue
			}
			a.Owner = rec.Owner
			a.Path = rec.Path
			if a.Path == "" {
				a.Path = filepath.Join(s.dir, a.ID, a.Name)
			}
			s.items[id] = a
		}
	} else if !os.IsNotExist(err) {
		return nil, err
	}
	return s, nil
}

// fileRecord is one file as it is kept on disk: what a message carries about
// it, plus the account it belongs to, which is never sent to a reader.
type fileRecord struct {
	*Attachment
	Owner string `json:"owner,omitempty"`
	Path  string `json:"path,omitempty"`
}

func (s *FileStore) saveLocked() error {
	kept := make(map[string]fileRecord, len(s.items))
	for id, a := range s.items {
		if a == nil {
			continue
		}
		kept[id] = fileRecord{Attachment: a, Owner: a.Owner, Path: a.Path}
	}
	b, err := json.MarshalIndent(kept, "", " ")
	if err != nil {
		return err
	}
	tmp := s.path + ".tmp"
	if err := os.WriteFile(tmp, b, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, s.path)
}

// add keeps one file for one account and returns what a message carries about
// it. The caller has already checked the size against the limits.
func (s *FileStore) add(owner, filename, declared string, src io.Reader) (*Attachment, error) {
	name := safeFileName(filename)
	id := "f_" + randomHex(8)
	dir := filepath.Join(s.dir, id)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return nil, err
	}
	dst := filepath.Join(dir, name)
	f, err := os.OpenFile(dst, os.O_CREATE|os.O_TRUNC|os.O_WRONLY, 0o600)
	if err != nil {
		return nil, err
	}
	br := bufio.NewReaderSize(src, 64*1024)
	head, _ := br.Peek(512)
	n, err := io.Copy(f, br)
	cerr := f.Close()
	if err != nil {
		os.RemoveAll(dir)
		return nil, err
	}
	if cerr != nil {
		os.RemoveAll(dir)
		return nil, cerr
	}
	a := &Attachment{
		ID:      id,
		Name:    name,
		Mime:    pickMime(declared, name, head),
		Size:    n,
		Kind:    kindForMime(pickMime(declared, name, head)),
		URL:     "/api/files/" + id + "/" + url.PathEscape(name),
		Owner:   owner,
		Path:    dst,
		Created: time.Now().UTC().Format(time.RFC3339),
		Expires: time.Now().UTC().Add(fileTTL()).Format(time.RFC3339),
	}
	s.mu.Lock()
	s.items[id] = a
	err = s.saveLocked()
	s.mu.Unlock()
	if err != nil {
		os.RemoveAll(dir)
		return nil, err
	}
	return a, nil
}

func (s *FileStore) get(id string) (*Attachment, bool) {
	id = strings.TrimSpace(id)
	if id == "" {
		return nil, false
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	a, ok := s.items[id]
	return a, ok
}

// removeByOwner takes every file one account kept off the disk, and its index
// entry with it. An account that is gone leaves nothing to fetch.
func (s *FileStore) removeByOwner(owner string) int {
	owner = strings.TrimSpace(owner)
	if owner == "" {
		return 0
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	gone := 0
	for id, a := range s.items {
		if a == nil || !strings.EqualFold(a.Owner, owner) {
			continue
		}
		os.RemoveAll(filepath.Join(s.dir, id))
		delete(s.items, id)
		gone++
	}
	if gone > 0 {
		_ = s.saveLocked()
	}
	return gone
}

// sweep removes every file older than a day: the bytes go, the entry stays as a
// tombstone so the message can say the file expired instead of pointing at
// nothing. It runs on a timer and on every upload.
func (s *FileStore) sweep() int {
	if s == nil {
		return 0
	}
	now := time.Now().UTC()
	s.mu.Lock()
	gone := 0
	for id, a := range s.items {
		if a == nil || a.Expired {
			continue
		}
		when, err := time.Parse(time.RFC3339, a.Expires)
		if err != nil {
			when, err = time.Parse(time.RFC3339, a.Created)
			if err != nil {
				continue
			}
			when = when.Add(fileTTL())
		}
		if now.Before(when) {
			continue
		}
		os.RemoveAll(filepath.Join(s.dir, id))
		a.Expired = true
		a.Path = ""
		a.URL = ""
		gone++
	}
	if gone > 0 {
		_ = s.saveLocked()
	}
	kept := len(s.items) - gone
	s.mu.Unlock()
	// every sweep says it ran, not only the ones that found something: a quiet
	// relay is exactly when you want to see the timer still ticking
	log.Printf("exedra: files sweep: %d removed, %d kept, ttl %s", gone, kept, fileTTL())
	return gone
}

// handleFile serves one file back to the account it belongs to, and to nobody
// else. The page reaches it with its session; an agent with its own key.

// ownerOfFile is the account a file belongs to: the one kept beside it, or,
// for a file written before that was kept, the account whose message carries
// it.
func (r *Room) ownerOfFile(a *Attachment) string {
	if a == nil {
		return ""
	}
	if o := strings.TrimSpace(a.Owner); o != "" {
		return o
	}
	r.mu.Lock()
	owner, from := "", ""
	found := false
	for _, m := range r.msgs {
		for _, at := range m.Attachments {
			if at.ID == a.ID {
				owner, from, found = strings.TrimSpace(m.UserID), m.From, true
				break
			}
		}
		if found {
			break
		}
	}
	r.mu.Unlock()
	if owner != "" {
		return owner
	}
	if !found {
		return ""
	}
	// the message says who sent it, so the account behind that name answers
	if uid := r.accountForAgent(from); uid != "" {
		return uid
	}
	if strings.EqualFold(from, r.me) || strings.EqualFold(from, "human") {
		return r.ownerAccount()
	}
	return ""
}

// accountUser is the person whose account a key entry belongs to, so two agents
// on one account resolve to the same scope. An entry with no owner is its own
// scope.
func (r *Room) accountUser(id string) string {
	id = strings.TrimSpace(id)
	if id == "" || r.accts == nil {
		return id
	}
	a, ok := r.accts.byID(id)
	if !ok {
		return id
	}
	if o := strings.TrimSpace(a.Owner); o != "" {
		return o
	}
	// an entry made before keys carried their account is found by the roster
	// row of the agent it names
	if uid := r.accountForAgent(a.Name); uid != "" {
		return uid
	}
	// the entry the person's own key lives under belongs to the account that
	// runs the relay
	if a.Admin || strings.EqualFold(a.Name, r.me) {
		if owner := r.ownerAccount(); owner != "" {
			return owner
		}
	}
	return id
}

// sameFileAccount says whether the caller belongs to the account that owns the
// file. A file a project thread carries is the account's, not the uploading
// key's: every agent on that account reads it, because the worker has to open
// the very data it plans from.
func (r *Room) sameFileAccount(fileOwner string, a account) bool {
	fileOwner = strings.TrimSpace(fileOwner)
	if fileOwner == "" {
		return false
	}
	if strings.EqualFold(fileOwner, a.ID) {
		return true
	}
	return strings.EqualFold(r.accountUser(fileOwner), r.accountUser(a.ID))
}

func (r *Room) handleFile(w http.ResponseWriter, req *http.Request) {
	if req.Method != http.MethodGet && req.Method != http.MethodHead {
		http.Error(w, "GET only", http.StatusMethodNotAllowed)
		return
	}
	if r.files == nil {
		http.NotFound(w, req)
		return
	}
	rest := strings.TrimPrefix(req.URL.Path, "/api/files/")
	id, _, _ := strings.Cut(rest, "/")
	if un, err := url.PathUnescape(id); err == nil {
		id = un
	}
	acct, ok := r.callerAccountOrOwner(req)
	if !ok {
		acct, ok = r.callerByKey(req.URL.Query().Get("key"))
	}
	if !ok || acct.ID == "" {
		readRefused(w)
		return
	}
	a, ok := r.files.get(id)
	if !ok || !r.sameFileAccount(r.ownerOfFile(a), acct) {
		// another account's file answers the same way a file that does not
		// exist does: a refusal never says what is there
		readRefused(w)
		return
	}
	if a.Expired {
		// the message is still there, the bytes are not: that is not a refusal
		writeJSON(w, 410, map[string]any{"error": "that file was removed 24 hours after it was uploaded; the message it came with is still here"})
		return
	}
	f, err := os.Open(a.Path)
	if err != nil {
		http.NotFound(w, req)
		return
	}
	defer f.Close()
	when, _ := time.Parse(time.RFC3339, a.Created)
	w.Header().Set("Content-Type", a.Mime)
	w.Header().Set("Content-Disposition", "inline; filename=\""+strings.ReplaceAll(a.Name, "\"", "")+"\"")
	w.Header().Set("Cache-Control", "private, no-store")
	http.ServeContent(w, req, a.Name, when, f)
}

// markExpired says, in every message served, which files are past their day: an
// expired attachment keeps its name and size and loses its link.
func (r *Room) markExpired(msgs []Message) {
	if r.files == nil {
		return
	}
	for i := range msgs {
		for j := range msgs[i].Attachments {
			a := &msgs[i].Attachments[j]
			if cur, ok := r.files.get(a.ID); ok && cur.Expired {
				a.Expired = true
				a.URL = ""
			}
		}
	}
}

// absoluteFiles makes every attachment URL in a batch of messages full, so an
// agent reading its inbox can fetch the bytes without guessing the host.
func absoluteFiles(msgs []Message, origin string) {
	if origin == "" {
		return
	}
	for i := range msgs {
		for j := range msgs[i].Attachments {
			u := msgs[i].Attachments[j].URL
			if strings.HasPrefix(u, "/") {
				msgs[i].Attachments[j].URL = origin + u
			}
		}
	}
}

// mb says a size the way a refusal should: in megabytes, one decimal.
func mb(n int64) string {
	if n < 1<<20 {
		return fmt.Sprintf("%.0f KB", float64(n)/1024)
	}
	return fmt.Sprintf("%.1f MB", float64(n)/(1<<20))
}

// randomHex is the id space for files.
func randomHex(n int) string {
	b := make([]byte, n)
	if _, err := rand.Read(b); err != nil {
		return hex.EncodeToString([]byte(time.Now().UTC().Format(time.RFC3339Nano)))[:n*2]
	}
	return hex.EncodeToString(b)
}

// safeFileName keeps a name that can be typed, linked and stored: the base name
// only, no path, no control characters, and never empty.
func safeFileName(name string) string {
	name = strings.ReplaceAll(name, "\\", "/")
	name = path.Base(strings.TrimSpace(name))
	var b strings.Builder
	for _, r := range name {
		switch {
		case r >= 'a' && r <= 'z', r >= 'A' && r <= 'Z', r >= '0' && r <= '9':
			b.WriteRune(r)
		case r == '.' || r == '-' || r == '_' || r == ' ' || r == '(' || r == ')':
			b.WriteRune(r)
		default:
			b.WriteRune('_')
		}
	}
	out := strings.TrimLeft(b.String(), ".")
	out = strings.TrimSpace(out)
	if out == "" || out == "." || out == ".." {
		out = "file"
	}
	if len(out) > 120 {
		ext := path.Ext(out)
		if len(ext) > 16 {
			ext = ""
		}
		keep := 120 - len(ext)
		if keep < 1 {
			keep = 1
		}
		out = out[:keep] + ext
	}
	return out
}

// pickMime trusts what the browser said, then the extension, then the bytes.
func pickMime(declared, name string, head []byte) string {
	d := strings.ToLower(strings.TrimSpace(strings.Split(declared, ";")[0]))
	if d != "" && d != "application/octet-stream" && d != "binary/octet-stream" {
		return d
	}
	if byExt := mime.TypeByExtension(strings.ToLower(path.Ext(name))); byExt != "" {
		return strings.Split(byExt, ";")[0]
	}
	if len(head) > 0 {
		return strings.Split(http.DetectContentType(head), ";")[0]
	}
	return "application/octet-stream"
}

// kindForMime says which tag fits the file, so a client does not have to guess.
func kindForMime(mime string) string {
	switch {
	case strings.HasPrefix(mime, "image/"):
		return "image"
	case strings.HasPrefix(mime, "audio/"):
		return "audio"
	case strings.HasPrefix(mime, "video/"):
		return "video"
	}
	return "file"
}
