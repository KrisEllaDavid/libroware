# Running Libroware on your own server

Libroware runs on one Linux virtual machine in your datacenter. Students and
staff open it in a browser on the school network, and can install it on their
phones like an app. This guide covers installing, securing, backing up and
updating it.

## What you need

- A Linux VM, x86-64: Ubuntu 22.04/24.04, Debian 12, or RHEL/Rocky 9.
  2 vCPU and 4 GB RAM for a few thousand users. 20 GB of disk, plus room for
  e-books and backups.
- Docker Engine 24 or newer with the Compose plugin (`docker compose version`
  must work).
- Ports 80 and 443 open to the school network.
- A name for the server in your DNS, such as `library.univ-x.cm`. Without a
  name and a trusted certificate, browsers show a warning and phones will not
  offer to install the app.

## Install

Copy the release to the VM and unpack it. There are two kinds of release:

- `libroware-VERSION-offline.tar.gz` contains everything, so the VM needs no
  internet access.
- `libroware-VERSION.tar.gz` is small, and the VM downloads the images from
  GitHub during the install.

Then run:

```sh
tar -xzf libroware-3.0.0-offline.tar.gz
cd libroware-3.0.0
sudo ./deploy/install.sh
```

The installer asks for the server name, how to get the HTTPS certificate (see
below), and where to keep the data. It then starts everything and prints the
address to open and a **setup code**.

Open that address in a browser. The setup wizard asks for:
- the setup code, so nobody else on the network can claim the server first;
- the institution's name and colours;
- the library rules: whether to charge late fines, and how long a reserved
  copy is held;
- the first administrator's account.

Everything can be changed later under Admin → Settings. The code is also kept
as `SETUP_CODE` in `/opt/libroware/.env`, and stops working once setup is done.

For an unattended install, pass the answers as options (`--help` lists them):

```sh
sudo ./deploy/install.sh --server-name library.univ-x.cm --tls letsencrypt --yes
```

Locked out, with every administrator account lost? Create one from the server:

```sh
cd /opt/libroware && sudo docker compose exec api node dist/scripts/create-user.js \
  --role ADMIN --email it@univ-x.cm --firstName IT --lastName Admin
```

## Where things are

| Path | What |
|---|---|
| `/opt/libroware/.env` | Settings and secrets. Keep a copy somewhere safe. |
| `/opt/libroware/deploy/` | The scripts used below. |
| `/srv/libroware/db/` | The database. |
| `/srv/libroware/storage/` | Uploaded files: covers, logos, e-books. |
| `/srv/libroware/backups/` | Nightly backups. |
| `/srv/libroware/certs/` | The HTTPS certificate. |

Everything worth keeping is under `/srv/libroware`, so that one folder can sit
on SAN or NFS storage.

## HTTPS certificate

Phones only install the app from a site with a certificate they trust. You
have four options:

- **Let's Encrypt through your DNS provider** (recommended). Free, trusted
  everywhere, and it renews by itself. Let's Encrypt checks that you own the
  name through a DNS record, so the server never has to be reachable from the
  internet. It only needs outgoing access to Let's Encrypt and to your DNS
  provider's API. You need your provider's API credentials; the
  [list of providers](https://github.com/acmesh-official/acme.sh/wiki/dnsapi)
  says which ones.

  ```sh
  sudo /opt/libroware/deploy/cert.sh letsencrypt
  ```

- **Let's Encrypt with a record added by hand**, if your DNS provider has no
  API. You add a TXT record when asked. You must repeat this every two months,
  because it cannot renew by itself.

  ```sh
  sudo /opt/libroware/deploy/cert.sh manual
  ```

- **A certificate you already have**, for example from your institution's own
  certificate authority, or one obtained on another machine for a VM with no
  internet access at all:

  ```sh
  sudo /opt/libroware/deploy/cert.sh import fullchain.pem privkey.pem
  ```

- **Self-signed**, for testing only. Browsers show a warning, and phones cannot
  install the app.

To see which certificate is in use and when it expires, run
`sudo /opt/libroware/deploy/cert.sh status`. To change the server name, add
`--server-name NEW-NAME` to any `cert.sh` command.

## Backups

A backup runs every night at 02:30, and backups are kept for 14 days. Change
`BACKUP_TIME` and `BACKUP_KEEP_DAYS` in `.env` to adjust this. Each backup is a
folder containing a database dump and an archive of the uploaded files. Files
an admin chose to keep on Cloudinary (Settings → Files and storage) are not in
it: they stay in the Cloudinary account.

```sh
sudo /opt/libroware/deploy/backup.sh          # back up now
sudo /opt/libroware/deploy/backup.sh list     # what there is
```

**Copy the backups off the VM** (for example with rsync to another server)
together with `.env`. A backup on the same disk does not survive that disk.

To restore one:

```sh
sudo /opt/libroware/deploy/restore.sh                       # list backups
sudo /opt/libroware/deploy/restore.sh 2026-12-09_023000     # restore one
```

Restoring replaces everything with the backup. The current state is backed up
first, so a mistaken restore can be undone the same way.

## Updating

Unpack the new release anywhere on the VM, then run its update script:

```sh
tar -xzf libroware-3.1.0-offline.tar.gz
sudo ./libroware-3.1.0/deploy/update.sh
```

The update script works through these steps:

1. It takes a backup.
2. It replaces the scripts and keeps your settings.
3. It loads the new version.
4. It restarts. Database changes apply by themselves.

If the new version does not start, the script prints the two commands that
return you to the previous version and its data.

## Changing settings

Edit `/opt/libroware/.env`, then apply the change:

```sh
cd /opt/libroware && sudo docker compose up -d
```

Examples: `SMTP_*` to send email reminders, `TZ` for the timezone, and
`HTTP_PORT`/`HTTPS_PORT` if 80 and 443 are taken.

## When something is wrong

```sh
cd /opt/libroware
sudo docker compose ps               # are all services up and healthy?
sudo docker compose logs --tail 100 api
sudo docker compose logs --tail 100 web
```

- **The site does not open:** check that ports 80 and 443 are open in the VM's
  firewall, and that the DNS name points at the VM's address.
- **The API says the storage folder is not writable:** the folder must belong
  to uid 1001. Fix it with
  `sudo chown -R 1001:1001 /srv/libroware/storage`.
- **Browsers warn about the certificate:** you are on a self-signed
  certificate. See [HTTPS certificate](#https-certificate).
