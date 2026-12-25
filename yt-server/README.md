# Nexra YouTube Downloader Server (Free Hosting Guide)

This lightweight Node.js server lets `nexra-site` fetch YouTube videos using `yt-dlp` and feed them straight into the browser's highlight-finder and clip editor.

## 1. Create a Free VM on Oracle Cloud (Always Free)
1. Sign up at [cloud.oracle.com](https://www.oracle.com/cloud/free/) (requires a card for verification, but **Always Free** instances are $0/month).
2. Create a Compute Instance:
   - **Image:** Ubuntu 22.04 or 24.04
   - **Shape:** `VM.Standard.E2.1.Micro` (Always Free AMD, 1 GB RAM) or `VM.Standard.A1.Flex` (Always Free Arm)
   - Save your SSH private key when creating the instance.

## 2. Install and Start the Server
SSH into your Oracle VM, copy this `yt-server` folder to it (or clone your repo), and run:

```bash
cd yt-server
chmod +x setup-oracle.sh
./setup-oracle.sh
```

Verify it's running:
```bash
curl http://127.0.0.1:8787/health
```

## 3. Get a Free HTTPS URL (Cloudflare Tunnel)
Browsers block `https://` sites from calling `http://` servers, so expose port `8787` with Cloudflare Tunnel (free, no domain needed):

```bash
cloudflared tunnel --url http://localhost:8787
```

Copy the `https://....trycloudflare.com` URL it prints. *(For a permanent URL that never changes on restart, create a free named tunnel in Cloudflare Zero Trust.)*

## 4. Connect it to `nexra-site`
In **Cloudflare Dashboard → Workers & Pages → `nexra-site` → Settings → Variables and Secrets (Production)**:
- Add variable **`YT_SERVER_URL`** = `https://your-tunnel-url.trycloudflare.com` (no trailing slash)
- Trigger a redeploy (or push a commit).

Once `YT_SERVER_URL` is set, pasting any YouTube link into Nexra automatically downloads the video, finds the best highlights, and opens the clip editor.

## Updating `yt-dlp`
If YouTube changes something and downloads fail, SSH into your VM and run:
```bash
sudo yt-dlp -U
```
