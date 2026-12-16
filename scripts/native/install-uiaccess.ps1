param(
    [string]$SourcePath = "",
    [string]$ManifestPath = "",
    [string]$ResultFile = "",
    [switch]$Uninstall
)

$ErrorActionPreference = 'Stop'

$CertSubject = 'CN=AgyReminder Local UIAccess'
$CertFriendlyName = 'AgyReminder Local UIAccess Code Signing'

function Write-Result {
    param([hashtable]$Payload)
    $json = $Payload | ConvertTo-Json -Compress
    if (-not [string]::IsNullOrWhiteSpace($ResultFile)) {
        try {
            $parent = Split-Path -Parent $ResultFile
            if ($parent -and -not (Test-Path -LiteralPath $parent)) {
                New-Item -ItemType Directory -Path $parent -Force | Out-Null
            }
            [System.IO.File]::WriteAllText($ResultFile, $json + "`n", (New-Object System.Text.UTF8Encoding($false)))
        } catch {
            # best effort
        }
    }
    Write-Output $json
}

function Fail-WithCode {
    param([string]$Code)
    $ex = New-Object System.Exception($Code)
    $ex.Data['ErrorCode'] = $Code
    throw $ex
}

function Test-IsAdmin {
    $id = [Security.Principal.WindowsIdentity]::GetCurrent()
    $principal = New-Object Security.Principal.WindowsPrincipal($id)
    return $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
}

function Get-ValidatedInstallDir {
    $pf = $env:ProgramFiles
    if ([string]::IsNullOrWhiteSpace($pf)) {
        Fail-WithCode 'invalid_install_dir'
    }
    $pfFull = [System.IO.Path]::GetFullPath($pf).TrimEnd('\')
    $dir = [System.IO.Path]::GetFullPath((Join-Path $pfFull 'AgyReminder')).TrimEnd('\')
    if (-not $dir.StartsWith($pfFull + '\', [System.StringComparison]::OrdinalIgnoreCase)) {
        Fail-WithCode 'invalid_install_dir'
    }
    if (Test-Path -LiteralPath $dir) {
        $item = Get-Item -LiteralPath $dir -Force
        if (($item.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -ne 0) {
            Fail-WithCode 'invalid_install_dir'
        }
        if (-not $item.PSIsContainer) {
            Fail-WithCode 'invalid_install_dir'
        }
    }
    return $dir
}

function Stop-OwnedBadgeHostProcesses {
    param([string]$TargetExePath)
    if ([string]::IsNullOrWhiteSpace($TargetExePath)) { return }
    $normTarget = [System.IO.Path]::GetFullPath($TargetExePath)
    $pids = @()
    try {
        $procs = Get-CimInstance Win32_Process -Filter "Name = 'BadgeHost.exe'" -ErrorAction SilentlyContinue
        foreach ($p in $procs) {
            if (-not [string]::IsNullOrWhiteSpace($p.ExecutablePath)) {
                $normProc = [System.IO.Path]::GetFullPath($p.ExecutablePath)
                if ([string]::Equals($normProc, $normTarget, [System.StringComparison]::OrdinalIgnoreCase)) {
                    $pids += [int]$p.ProcessId
                }
            }
        }
    } catch {
        Get-Process -Name 'BadgeHost' -ErrorAction SilentlyContinue | ForEach-Object {
            try {
                if ($_.MainModule -and [string]::Equals([System.IO.Path]::GetFullPath($_.MainModule.FileName), $normTarget, [System.StringComparison]::OrdinalIgnoreCase)) {
                    $pids += [int]$_.Id
                }
            } catch {}
        }
    }
    foreach ($pidItem in ($pids | Select-Object -Unique)) {
        try { Stop-Process -Id $pidItem -Force -ErrorAction SilentlyContinue } catch {}
    }
    if ($pids.Count -gt 0) {
        Start-Sleep -Milliseconds 300
    }
}

function Test-CertExistsInStore {
    param([string]$StoreName, [string]$Thumbprint)
    if ([string]::IsNullOrWhiteSpace($Thumbprint)) { return $false }
    $store = New-Object System.Security.Cryptography.X509Certificates.X509Store($StoreName, 'LocalMachine')
    $store.Open([System.Security.Cryptography.X509Certificates.OpenFlags]::ReadOnly)
    try {
        $matches = $store.Certificates.Find(
            [System.Security.Cryptography.X509Certificates.X509FindType]::FindByThumbprint,
            $Thumbprint,
            $false
        )
        return $matches.Count -gt 0
    } finally {
        $store.Close()
    }
}

function Remove-CertStrictly {
    param(
        [string]$StoreName,
        [string]$Thumbprint,
        [switch]$DeletePrivateKey
    )
    if ([string]::IsNullOrWhiteSpace($Thumbprint)) { return @{ removed = 0; ok = $true } }
    if (-not (Test-CertExistsInStore -StoreName $StoreName -Thumbprint $Thumbprint)) {
        return @{ removed = 0; ok = $true }
    }

    if ($DeletePrivateKey -and $StoreName -eq 'My') {
        $certPath = "Cert:\LocalMachine\My\$Thumbprint"
        if (Test-Path -LiteralPath $certPath) {
            Remove-Item -LiteralPath $certPath -DeleteKey -Force -ErrorAction Stop
            if (Test-CertExistsInStore -StoreName 'My' -Thumbprint $Thumbprint) {
                return @{ removed = 0; ok = $false }
            }
            return @{ removed = 1; ok = $true }
        }
    }

    $removed = 0
    $store = New-Object System.Security.Cryptography.X509Certificates.X509Store($StoreName, 'LocalMachine')
    $store.Open([System.Security.Cryptography.X509Certificates.OpenFlags]::ReadWrite)
    try {
        $matches = $store.Certificates.Find(
            [System.Security.Cryptography.X509Certificates.X509FindType]::FindByThumbprint,
            $Thumbprint,
            $false
        )
        foreach ($c in $matches) {
            $store.Remove($c)
            $removed++
        }
    } finally {
        $store.Close()
    }

    $stillThere = Test-CertExistsInStore -StoreName $StoreName -Thumbprint $Thumbprint
    return @{ removed = $removed; ok = (-not $stillThere) }
}

function Read-InstallMeta {
    param([string]$MetaPath)
    if (-not (Test-Path -LiteralPath $MetaPath -PathType Leaf)) { return $null }
    try {
        $obj = Get-Content -LiteralPath $MetaPath -Raw -Encoding utf8 | ConvertFrom-Json
        if ($null -eq $obj -or $obj.schema -ne 1) { return $null }
        if ($obj.certSubject -ne $CertSubject) { return $null }
        if ([string]::IsNullOrWhiteSpace($obj.certThumbprint) -or $obj.certThumbprint -notmatch '^[A-Fa-f0-9]{40}$') {
            return $null
        }
        return $obj
    } catch {
        return $null
    }
}

function Get-OwnedThumbprintsFromMeta {
    param($Meta)
    $list = New-Object 'System.Collections.Generic.HashSet[string]' ([System.StringComparer]::OrdinalIgnoreCase)
    if ($null -eq $Meta) { return ,$list }
    if (-not [string]::IsNullOrWhiteSpace($Meta.certThumbprint) -and $Meta.certThumbprint -match '^[A-Fa-f0-9]{40}$') {
        [void]$list.Add(([string]$Meta.certThumbprint).ToUpperInvariant())
    }
    if ($Meta.ownedThumbprints) {
        foreach ($tp in $Meta.ownedThumbprints) {
            if (-not [string]::IsNullOrWhiteSpace($tp) -and $tp -match '^[A-Fa-f0-9]{40}$') {
                [void]$list.Add(([string]$tp).ToUpperInvariant())
            }
        }
    }
    return ,$list
}

function Get-LegacyOwnedThumbprintFromExe {
    param([string]$ExePath)
    if (-not (Test-Path -LiteralPath $ExePath -PathType Leaf)) { return $null }
    try {
        $sig = Get-AuthenticodeSignature -LiteralPath $ExePath
        if ($sig -and $sig.Status -eq 'Valid' -and $sig.SignerCertificate -and
            $sig.SignerCertificate.Subject -eq $CertSubject) {
            $tp = ([string]$sig.SignerCertificate.Thumbprint).ToUpperInvariant()
            $myCert = Get-ChildItem -LiteralPath "Cert:\LocalMachine\My\$tp" -ErrorAction SilentlyContinue | Select-Object -First 1
            if ($myCert -and $myCert.Subject -eq $CertSubject -and $myCert.FriendlyName -eq $CertFriendlyName) {
                return $tp
            }
        }
    } catch {}
    return $null
}

function Get-FileSha256Hex {
    param([string]$FilePath)
    $sha = [System.Security.Cryptography.SHA256]::Create()
    try {
        $bytes = [System.IO.File]::ReadAllBytes($FilePath)
        $hashBytes = $sha.ComputeHash($bytes)
        return ([System.BitConverter]::ToString($hashBytes) -replace '-', '').ToLowerInvariant()
    } finally {
        $sha.Dispose()
    }
}

$stagedFiles = @()
$backupPairs = @()
$committedTargets = @()
$createdCertThumbprint = $null
$addedToRoot = $null
$addedToTrustedPublisher = $null

try {
    if (-not (Test-IsAdmin)) {
        Fail-WithCode 'not_admin'
    }

    $InstallDir = Get-ValidatedInstallDir
    $targetExe = Join-Path $InstallDir 'BadgeHost.exe'
    $targetHash = Join-Path $InstallDir 'BadgeHost.sha256'
    $metaPath = Join-Path $InstallDir 'install-meta.json'

    if ($Uninstall) {
        $meta = Read-InstallMeta -MetaPath $metaPath
        $ownedThumbprints = Get-OwnedThumbprintsFromMeta -Meta $meta
        $ownershipVerified = ($null -ne $meta)

        if (-not $ownershipVerified) {
            $legacyTp = Get-LegacyOwnedThumbprintFromExe -ExePath $targetExe
            if ($legacyTp) {
                [void]$ownedThumbprints.Add($legacyTp)
                $ownershipVerified = $true
            }
        }

        if (-not $ownershipVerified) {
            if (-not (Test-Path -LiteralPath $InstallDir)) {
                Write-Result @{ ok = $true; action = 'uninstall'; removedDir = $false; removedCerts = 0 }
                exit 0
            }
            Fail-WithCode 'ownership_unverified'
        }

        Stop-OwnedBadgeHostProcesses -TargetExePath $targetExe

        # Step 1: Remove binary & staging files first, keeping install-meta.json until cert/key cleanup succeeds
        $preCleanFiles = @($targetExe, $targetHash)
        if (Test-Path -LiteralPath $InstallDir) {
            Get-ChildItem -LiteralPath $InstallDir -File -ErrorAction SilentlyContinue | Where-Object {
                $_.Name -match '^(BadgeHost\.\d+\.tmp\.exe|BadgeHost\.\d+\.tmp\.sha256|install-meta\.\d+\.tmp\.json|BadgeHost\.exe\.\d+\.bak|BadgeHost\.sha256\.\d+\.bak|install-meta\.json\.\d+\.bak)$'
            } | ForEach-Object {
                $preCleanFiles += $_.FullName
            }
        }
        foreach ($file in $preCleanFiles) {
            if (Test-Path -LiteralPath $file -PathType Leaf) {
                Remove-Item -LiteralPath $file -Force
            }
        }

        # Step 2: Remove all plugin-owned certificates and private keys strictly; retain remaining on partial failure
        $removedCerts = 0
        $remainingThumbprints = New-Object System.Collections.Generic.List[string]
        foreach ($tp in $ownedThumbprints) {
            $allCleared = $true
            try {
                $r1 = Remove-CertStrictly -StoreName 'TrustedPublisher' -Thumbprint $tp
                $removedCerts += $r1.removed
                if (-not $r1.ok) { $allCleared = $false }

                $r2 = Remove-CertStrictly -StoreName 'Root' -Thumbprint $tp
                $removedCerts += $r2.removed
                if (-not $r2.ok) { $allCleared = $false }

                $r3 = Remove-CertStrictly -StoreName 'My' -Thumbprint $tp -DeletePrivateKey
                $removedCerts += $r3.removed
                if (-not $r3.ok) { $allCleared = $false }
            } catch {
                $allCleared = $false
            }
            if (-not $allCleared) {
                $remainingThumbprints.Add($tp)
            }
        }

        if ($remainingThumbprints.Count -gt 0) {
            # Keep ownership metadata updated with remaining thumbprints so retry uninstall can finish cleanly
            $retryMeta = @{
                schema = 1
                certSubject = $CertSubject
                certThumbprint = $remainingThumbprints[0]
                ownedThumbprints = @($remainingThumbprints)
                pendingUninstall = $true
            } | ConvertTo-Json -Depth 4
            [System.IO.File]::WriteAllText($metaPath, $retryMeta + "`n", (New-Object System.Text.UTF8Encoding($false)))
            Fail-WithCode 'cert_cleanup_failed'
        }

        # Step 3: All certs/keys cleanly removed -> delete install-meta.json and remove directory only if completely empty
        if (Test-Path -LiteralPath $metaPath -PathType Leaf) {
            Remove-Item -LiteralPath $metaPath -Force
        }

        $removedDir = $false
        if (Test-Path -LiteralPath $InstallDir) {
            $remaining = @(Get-ChildItem -LiteralPath $InstallDir -Force -ErrorAction SilentlyContinue)
            if ($remaining.Count -eq 0) {
                Remove-Item -LiteralPath $InstallDir -Force
                $removedDir = $true
            }
        }

        Write-Result @{
            ok = $true
            action = 'uninstall'
            removedDir = $removedDir
            removedCerts = $removedCerts
        }
        exit 0
    }

    if ([string]::IsNullOrWhiteSpace($SourcePath) -or -not (Test-Path -LiteralPath $SourcePath -PathType Leaf)) {
        Fail-WithCode 'missing_source'
    }
    if ([string]::IsNullOrWhiteSpace($ManifestPath) -or -not (Test-Path -LiteralPath $ManifestPath -PathType Leaf)) {
        Fail-WithCode 'missing_manifest'
    }

    $sysRoot = if (-not [string]::IsNullOrWhiteSpace($env:SystemRoot)) { $env:SystemRoot } else { [Environment]::GetFolderPath('Windows') }
    $cscCandidates = @(
        (Join-Path $sysRoot 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'),
        (Join-Path $sysRoot 'Microsoft.NET\Framework\v4.0.30319\csc.exe')
    )
    $wpfCandidates = @(
        (Join-Path $sysRoot 'Microsoft.NET\Framework64\v4.0.30319\WPF'),
        (Join-Path $sysRoot 'Microsoft.NET\Framework\v4.0.30319\WPF')
    )
    $cscPath = $null
    $wpfDir = $null
    for ($i = 0; $i -lt $cscCandidates.Count; $i++) {
        if ((Test-Path -LiteralPath $cscCandidates[$i] -PathType Leaf) -and (Test-Path -LiteralPath $wpfCandidates[$i] -PathType Container)) {
            $cscPath = $cscCandidates[$i]
            $wpfDir = $wpfCandidates[$i]
            break
        }
    }
    if (-not $cscPath) {
        Fail-WithCode 'csc_not_found'
    }

    # Compute deterministic source+manifest hash matching badge-bridge.mjs computeUiAccessHash()
    $sha = [System.Security.Cryptography.SHA256]::Create()
    try {
        $srcBytes = [System.IO.File]::ReadAllBytes($SourcePath)
        $sepBytes = [System.Text.Encoding]::UTF8.GetBytes("`n---`n")
        $manBytes = [System.IO.File]::ReadAllBytes($ManifestPath)
        $combined = New-Object byte[] ($srcBytes.Length + $sepBytes.Length + $manBytes.Length)
        [System.Buffer]::BlockCopy($srcBytes, 0, $combined, 0, $srcBytes.Length)
        [System.Buffer]::BlockCopy($sepBytes, 0, $combined, $srcBytes.Length, $sepBytes.Length)
        [System.Buffer]::BlockCopy($manBytes, 0, $combined, $srcBytes.Length + $sepBytes.Length, $manBytes.Length)
        $hashBytes = $sha.ComputeHash($combined)
        $sourceHash = ([System.BitConverter]::ToString($hashBytes) -replace '-', '').ToLowerInvariant()
    } finally {
        $sha.Dispose()
    }

    # Step 1: Compile first BEFORE modifying any certificate store!
    if (-not (Test-Path -LiteralPath $InstallDir)) {
        New-Item -ItemType Directory -Path $InstallDir -Force | Out-Null
    }
    $InstallDir = Get-ValidatedInstallDir
    $tmpExe = Join-Path $InstallDir ("BadgeHost.$PID.tmp.exe")
    $tmpHash = Join-Path $InstallDir ("BadgeHost.$PID.tmp.sha256")
    $tmpMeta = Join-Path $InstallDir ("install-meta.$PID.tmp.json")
    $stagedFiles = @($tmpExe, $tmpHash, $tmpMeta)

    $cscArgs = @(
        '/nologo',
        '/optimize+',
        '/target:winexe',
        "/win32manifest:$ManifestPath",
        "/out:$tmpExe",
        '/r:System.dll',
        '/r:System.Core.dll',
        '/r:System.Drawing.dll',
        '/r:System.Windows.Forms.dll',
        '/r:System.Web.Extensions.dll',
        "/r:$(Join-Path $wpfDir 'UIAutomationClient.dll')",
        "/r:$(Join-Path $wpfDir 'UIAutomationTypes.dll')",
        "/r:$(Join-Path $wpfDir 'WindowsBase.dll')",
        $SourcePath
    )

    $null = & $cscPath @cscArgs 2>&1
    if ($LASTEXITCODE -ne 0 -or -not (Test-Path -LiteralPath $tmpExe -PathType Leaf)) {
        Fail-WithCode 'compile_failed'
    }

    # Step 2: Reuse ONLY a verified plugin-owned certificate; preserve previous thumbprints across rotation
    $existingMeta = Read-InstallMeta -MetaPath $metaPath
    $ownedThumbprints = Get-OwnedThumbprintsFromMeta -Meta $existingMeta
    $reuseThumbprint = $null
    if ($existingMeta -and -not [string]::IsNullOrWhiteSpace($existingMeta.certThumbprint)) {
        $reuseThumbprint = ([string]$existingMeta.certThumbprint).ToUpperInvariant()
    } else {
        $legacyTp = Get-LegacyOwnedThumbprintFromExe -ExePath $targetExe
        if ($legacyTp) {
            $reuseThumbprint = $legacyTp
            [void]$ownedThumbprints.Add($legacyTp)
        }
    }

    $cert = $null
    if ($reuseThumbprint) {
        $cert = Get-ChildItem -LiteralPath "Cert:\LocalMachine\My\$reuseThumbprint" -ErrorAction SilentlyContinue |
            Where-Object {
                $_.HasPrivateKey -and
                $_.Subject -eq $CertSubject -and
                $_.FriendlyName -eq $CertFriendlyName -and
                $_.NotAfter -gt (Get-Date).AddDays(30)
            } |
            Select-Object -First 1
    }

    if (-not $cert) {
        $cert = New-SelfSignedCertificate `
            -Type CodeSigningCert `
            -KeyUsage DigitalSignature `
            -KeyExportPolicy NonExportable `
            -Subject $CertSubject `
            -FriendlyName $CertFriendlyName `
            -CertStoreLocation 'Cert:\LocalMachine\My' `
            -HashAlgorithm SHA256 `
            -KeyLength 2048 `
            -NotAfter (Get-Date).AddYears(2)
        $createdCertThumbprint = ([string]$cert.Thumbprint).ToUpperInvariant()
    }

    $activeThumbprint = ([string]$cert.Thumbprint).ToUpperInvariant()
    [void]$ownedThumbprints.Add($activeThumbprint)

    # Step 3: Trust public certificate (no private key) in LocalMachine Root and TrustedPublisher
    $publicBytes = $cert.Export([System.Security.Cryptography.X509Certificates.X509ContentType]::Cert)
    $publicCert = New-Object System.Security.Cryptography.X509Certificates.X509Certificate2 (,$publicBytes)
    foreach ($storeName in @('Root', 'TrustedPublisher')) {
        $store = New-Object System.Security.Cryptography.X509Certificates.X509Store($storeName, 'LocalMachine')
        $store.Open([System.Security.Cryptography.X509Certificates.OpenFlags]::ReadWrite)
        try {
            $existing = $store.Certificates.Find(
                [System.Security.Cryptography.X509Certificates.X509FindType]::FindByThumbprint,
                $activeThumbprint,
                $false
            )
            if ($existing.Count -eq 0) {
                $store.Add($publicCert)
                if ($storeName -eq 'Root') { $addedToRoot = $activeThumbprint }
                if ($storeName -eq 'TrustedPublisher') { $addedToTrustedPublisher = $activeThumbprint }
            }
        } finally {
            $store.Close()
        }
    }

    # Step 4: Sign and strictly verify signature + signer thumbprint
    $null = Set-AuthenticodeSignature -LiteralPath $tmpExe -Certificate $cert -HashAlgorithm SHA256
    $verifyResult = Get-AuthenticodeSignature -LiteralPath $tmpExe
    if (-not $verifyResult -or $verifyResult.Status -ne 'Valid' -or
        -not $verifyResult.SignerCertificate -or
        $verifyResult.SignerCertificate.Thumbprint.ToUpperInvariant() -ne $activeThumbprint) {
        Fail-WithCode 'verify_failed'
    }

    $exeSha256 = Get-FileSha256Hex -FilePath $tmpExe

    # Step 5: Stage all target files before touching any existing installation
    $metaPayload = @{
        schema = 1
        certSubject = $CertSubject
        certThumbprint = $activeThumbprint
        ownedThumbprints = @($ownedThumbprints)
        sourceSha256 = $sourceHash
        exeSha256 = $exeSha256
        installedAt = (Get-Date).ToUniversalTime().ToString('o')
    } | ConvertTo-Json -Depth 4
    [System.IO.File]::WriteAllText($tmpMeta, $metaPayload + "`n", (New-Object System.Text.UTF8Encoding($false)))
    [System.IO.File]::WriteAllText($tmpHash, $sourceHash + "`n", (New-Object System.Text.UTF8Encoding($false)))

    # Step 6: Stop only our own installed BadgeHost.exe instance, back up old files, and swap all 3 files
    Stop-OwnedBadgeHostProcesses -TargetExePath $targetExe

    $targets = @(
        @{ tmp = $tmpExe; dst = $targetExe; bak = "$targetExe.$PID.bak"; hadOld = $false },
        @{ tmp = $tmpHash; dst = $targetHash; bak = "$targetHash.$PID.bak"; hadOld = $false },
        @{ tmp = $tmpMeta; dst = $metaPath; bak = "$metaPath.$PID.bak"; hadOld = $false }
    )
    foreach ($t in $targets) {
        if (Test-Path -LiteralPath $t.dst -PathType Leaf) {
            Move-Item -LiteralPath $t.dst -Destination $t.bak -Force
            $t.hadOld = $true
            $backupPairs += $t
        }
    }
    foreach ($t in $targets) {
        Move-Item -LiteralPath $t.tmp -Destination $t.dst -Force
        $committedTargets += $t
    }

    # Commit succeeded -> clean up backups
    foreach ($t in $backupPairs) {
        if (Test-Path -LiteralPath $t.bak -PathType Leaf) {
            try { Remove-Item -LiteralPath $t.bak -Force -ErrorAction SilentlyContinue } catch {}
        }
    }
    $backupPairs = @()
    $committedTargets = @()
    $stagedFiles = @()

    Write-Result @{
        ok = $true
        action = 'install'
        signatureStatus = [string]$verifyResult.Status
    }
    exit 0
} catch {
    $rollbackFailed = $false

    # Full rollback: remove newly landed targets without backups, restore backed-up targets, remove staged files
    foreach ($t in $committedTargets) {
        if (-not $t.hadOld -and (Test-Path -LiteralPath $t.dst -PathType Leaf)) {
            try { Remove-Item -LiteralPath $t.dst -Force } catch { $rollbackFailed = $true }
        }
    }
    foreach ($t in $backupPairs) {
        try {
            if (Test-Path -LiteralPath $t.bak -PathType Leaf) {
                Move-Item -LiteralPath $t.bak -Destination $t.dst -Force
            }
        } catch {
            $rollbackFailed = $true
        }
    }
    foreach ($sf in $stagedFiles) {
        if ($sf -and (Test-Path -LiteralPath $sf -PathType Leaf)) {
            try { Remove-Item -LiteralPath $sf -Force -ErrorAction SilentlyContinue } catch {}
        }
    }
    if ($addedToTrustedPublisher) {
        try {
            $rb1 = Remove-CertStrictly -StoreName 'TrustedPublisher' -Thumbprint $addedToTrustedPublisher
            if (-not $rb1.ok) { $rollbackFailed = $true }
        } catch { $rollbackFailed = $true }
    }
    if ($addedToRoot) {
        try {
            $rb2 = Remove-CertStrictly -StoreName 'Root' -Thumbprint $addedToRoot
            if (-not $rb2.ok) { $rollbackFailed = $true }
        } catch { $rollbackFailed = $true }
    }
    if ($createdCertThumbprint) {
        try {
            $rb3 = Remove-CertStrictly -StoreName 'My' -Thumbprint $createdCertThumbprint -DeletePrivateKey
            if (-not $rb3.ok) { $rollbackFailed = $true }
        } catch { $rollbackFailed = $true }
    }

    $code = if ($rollbackFailed) {
        'rollback_failed'
    } elseif ($_.Exception -and $_.Exception.Data['ErrorCode']) {
        [string]$_.Exception.Data['ErrorCode']
    } elseif ($Uninstall) {
        'uninstall_failed'
    } else {
        'install_failed'
    }

    Write-Result @{
        ok = $false
        action = if ($Uninstall) { 'uninstall' } else { 'install' }
        errorCode = $code
    }
    exit 1
}
