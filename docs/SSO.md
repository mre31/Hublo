# Single sign-on for apps behind a reverse proxy

Hublo can tell a reverse proxy whether the browser holds a valid Hublo session, so apps added to the
dashboard do not each ask for their own password.

`GET /api/auth/verify` needs only the `hublo_session` cookie. It returns `204` for a valid session and
`401` otherwise, with `Cache-Control: no-store`. It never returns a body and never extends the session.

## Why a proxy is needed

Browsers send cookies to every port on a host, so the Hublo cookie already reaches apps such as
`host:8989`. Nothing checks it there, though. A proxy must sit in front of each app, ask Hublo to verify
the cookie, and only then forward the request. Bind the app itself to `127.0.0.1` (or firewall its port)
so the proxy cannot be bypassed. Apps set to "no authentication" are open to anyone who can reach them
directly.

Hublo must be opened on the same host name as the proxied apps (for example `home-server:8420` and
`home-server:18989`), or the cookie is not sent. If the proxy reaches Hublo under a host name that is not
an IP literal, add it to `allowed_hosts` in `config.toml`.

## Caddy example

```caddyfile
:8989 {
	forward_auth 127.0.0.1:8420 {
		uri /api/auth/verify
		copy_headers Cookie
		@denied status 401
		handle_response @denied {
			redir http://{host}:8420/ 302
		}
	}
	reverse_proxy 127.0.0.1:18989
}
```

nginx: use `auth_request /hublo-verify;` with an internal location that proxies to
`http://127.0.0.1:8420/api/auth/verify` and passes the `Cookie` header, and
`error_page 401 = @login;` to redirect to Hublo.

## Per-app settings

| App | Setting |
|---|---|
| Sonarr, Radarr, Prowlarr | Settings → General → Authentication: *Enabled* / Required: *Disabled for Local Addresses*, or set `<AuthenticationMethod>External</AuthenticationMethod>` in `config.xml` |
| Bazarr | Settings → General → Security → Authentication: *None* |
| qBittorrent | Options → Web UI → *Bypass authentication for clients in whitelisted IP subnets*, add the proxy address (`127.0.0.1/32`) |

Mobile and TV apps that talk to an app's API directly (for example Jellyfin clients) do not pass through
the browser cookie flow and keep their own sign-in. Portainer and Jellyfin need OIDC, which Hublo does
not provide yet.
