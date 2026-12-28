# Development deployment
- Production: master, existing VM checkouts and existing Compose projects; perabel.net redirects to front.perabel.net.
- Development: develop, VM checkouts under ~/perabel-develop, Compose project perabel-develop, private Docker network and Mongo volume, ports 127.0.0.1:3100 (frontend) / 3101 (backend).
- Bootstrap BEFORE merging deployment PRs: configure DNS A record for develop.perabel.net at the VM's public IP, provision a separate OAuth client with callback https://develop.perabel.net/api/auth/callback, and a separate profile bucket perabel-develop-profile-images with VM service account access (or profile uploads will fail).
- On the VM: copy .env.develop.example to ~/.config/perabel/develop.env, chmod 600, set distinct random JWT keys and NATS token and development Google credentials. Never copy or symlink the production .env. The existing read-only game-core credential is used for builds.
- After merging backend PR, run its develop workflow first to bootstrap. Then merge frontend/game workflow PRs and run each develop workflow if needed. Gateway PR will install a separate TLS vhost using existing Certbot account and webroot. If DNS or certificate fails, fix and rerun the develop gateway workflow.
- Review GitHub branch rules: require PR and status checks for master/develop, disable force-push and deletion. The repository owner should enable these rules in GitHub settings.
- Promote only after integration checks via develop -> master PR. Master checkout and deployment jobs for backend/frontend/games remain unchanged.
- game-core remains pinned by package-lock.json; test develop core updates via game-specific PRs before promotion. Existing production dependency automation is unchanged.
- Verify: curl -I https://perabel.net; curl -I https://develop.perabel.net; curl 'https://develop.perabel.net/socket.io/?EIO=4&transport=polling'; test login and game in the browser. Do not claim active deployment until these pass.
