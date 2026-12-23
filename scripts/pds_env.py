#!/usr/bin/env python3
"""Generate pds/pds.env with fresh secrets for a local dev PDS. Idempotent:
keeps existing secrets if the file already exists so accounts survive restarts."""
import secrets
from pathlib import Path
from cryptography.hazmat.primitives.asymmetric import ec

here = Path(__file__).resolve().parent.parent / "pds"
env = here / "pds.env"
if env.exists():
    print(f"{env} exists; keeping existing secrets")
    raise SystemExit(0)

key = ec.generate_private_key(ec.SECP256K1())
rot = format(key.private_numbers().private_value, "064x")
lines = {
    "PDS_HOSTNAME": "localhost",
    "PDS_PORT": "2583",
    "PDS_DATADIR": "/pds",
    "PDS_BLOBSTORE_DISK_LOCATION": "/pds/blocks",
    "PDS_BLOBSTORE_DISK_TMP_LOCATION": "/pds/tmp",
    "PDS_JWT_SECRET": secrets.token_hex(16),
    "PDS_ADMIN_PASSWORD": secrets.token_hex(16),
    "PDS_PLC_ROTATION_KEY_K256_PRIVATE_KEY_HEX": rot,
    "PDS_DEV_MODE": "true",
    "PDS_INVITE_REQUIRED": "false",
    "PDS_EMAIL_SMTP_URL": "",
    "PDS_EMAIL_FROM_ADDRESS": "",
    "LOG_ENABLED": "true",
    "LOG_LEVEL": "info",
}
env.write_text("".join(f"{k}={v}\n" for k, v in lines.items()))
print(f"wrote {env}")
