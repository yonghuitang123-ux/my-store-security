# Daily pull of the production database backup to an offline-ish Windows PC (Task Scheduler).
#
# Pull model on purpose: the server has no credentials for this PC, so even a fully
# compromised server cannot delete or encrypt these copies. Keeps the newest 14.
# The dumps contain customer data: keep the destination folder private and encrypted (BitLocker).
#
# Task Scheduler: daily, "run as soon as possible after a scheduled start is missed".
$ErrorActionPreference = 'Stop'
$root   = Join-Path $env:USERPROFILE 'ServerBackups'
$dest   = Join-Path $root 'db'
$log    = Join-Path $root 'pull-db-backup.log'
$git    = 'C:\Program Files\Git\usr\bin'          # ssh/scp/gzip from Git for Windows
$ssh    = Join-Path $git 'ssh.exe'
$scp    = Join-Path $git 'scp.exe'
$gzip   = Join-Path $git 'gzip.exe'
$server = 'backup-reader@your-server.example.com'  # use a key that can only read the backup folder
$remote = '/opt/backups/medusa'
$keep   = 14

function Write-Log($m) { Add-Content -Path $log -Value ('{0} {1}' -f (Get-Date -Format 's'), $m) }

New-Item -ItemType Directory -Force -Path $dest | Out-Null
try {
  $latest = "$(& $ssh -o BatchMode=yes -o ConnectTimeout=30 $server "ls -1d $remote/20*Z | tail -1")".Trim()
  if ($LASTEXITCODE -ne 0) { throw "ssh exit $LASTEXITCODE" }
  # never trust a path coming back from the server
  if ($latest -notmatch '^/opt/backups/medusa/20\d{6}T\d{6}Z$') { throw "unexpected backup path: $latest" }
  $stamp = Split-Path $latest -Leaf
  $file  = Join-Path $dest "database-$stamp.sql.gz"
  if (Test-Path $file) { Write-Log "already have $stamp"; exit 0 }

  $remoteSize = [int64]("$(& $ssh -o BatchMode=yes -o ConnectTimeout=30 $server "stat -c %s $latest/database.sql.gz")".Trim())
  $tmp = "$file.part"
  & $scp -q -o BatchMode=yes -o ConnectTimeout=30 "${server}:$latest/database.sql.gz" $tmp
  if ($LASTEXITCODE -ne 0) { throw "scp exit $LASTEXITCODE" }
  $localSize = (Get-Item $tmp).Length
  if ($localSize -ne $remoteSize) { Remove-Item $tmp -Force; throw "size mismatch $localSize vs $remoteSize" }
  & $gzip -t $tmp                                   # integrity check before keeping it
  if ($LASTEXITCODE -ne 0) { Remove-Item $tmp -Force; throw 'gzip test failed' }
  Move-Item $tmp $file

  Get-ChildItem $dest -Filter 'database-*.sql.gz' | Sort-Object Name -Descending | Select-Object -Skip $keep | Remove-Item -Force
  Write-Log "ok $stamp $localSize bytes"
} catch {
  Write-Log "FAILED $_"
  exit 1
}
