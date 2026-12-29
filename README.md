# Education drive files (Stage 3: uploads with processing)

For an NGO running rural education drives: volunteers upload documents and photos, everyone signed in sees them live.

## Run
    npm install
    npm start      # http://localhost:3000
    npm test

## Architecture
    Browser --chunks (256 KB, HTTP PUT)--> Node server --> data/ (part, file, thumb, json)
    Browser <--live list (Server-Sent Events)-- Node server
    complete: size check -> file signature -> scan hook -> sharp thumbnail -> ready

- **Chunked uploads:** the client picks the upload ID, so retrying a request is safe. The server accepts a chunk only at its current offset; on 409 the client resyncs.
- **Reconnection:** chunks retry with backoff on network and 5xx errors. EventSource reconnects and receives a full snapshot. Partial uploads survive a server restart. Retries stop after about 30 seconds.
- **Race conditions:** a per-upload lock serialises chunk, complete and delete. Deleted IDs cannot be recreated while the server is running.
- **Permissions (enforced on the server):** volunteers upload and delete their own; coordinators delete any; viewers only read.
- **Optimistic UI:** rows appear and disappear at once. A rejected upload is removed with a reason; a failed delete is restored.
- **Validation:** JPG, PNG, PDF; 10 MB; file signature must match. PDFs get a generic preview tile and open in the browser.
- **Virus scan:** `scan.js` is the hook. By default it only detects the EICAR test marker. Set `CLAMSCAN=clamdscan` to use ClamAV.

## Limits
Demo access codes instead of real login, and the token appears in file and event URLs. State is held by one server process with local disk. Reloading the page during an upload abandons it (use Cancel to remove it). The "Make delete fail" box exists only for the demo.
