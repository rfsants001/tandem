[CmdletBinding(SupportsShouldProcess)]
param(
    [Parameter(Mandatory)][ValidateScript({Test-Path -LiteralPath $_ -PathType Leaf})][string]$FilePath,
    [Parameter(Mandatory)][ValidatePattern('^[a-fA-F0-9]{40}$')][string]$Thumbprint,
    [Parameter(Mandatory)][ValidatePattern('^https?://')][uri]$TimestampServer
)
$ErrorActionPreference = 'Stop'
$target = Get-Item -LiteralPath $FilePath
if ($target.Extension -ne '.exe' -or ($target.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
    throw 'Expected a regular Windows executable.'
}
$now = Get-Date
$certificate = Get-ChildItem -Path Cert:\CurrentUser\My, Cert:\LocalMachine\My -CodeSigningCert |
    Where-Object {
        $_.Thumbprint -eq $Thumbprint -and $_.HasPrivateKey -and
        $_.NotBefore -le $now -and $_.NotAfter -gt $now
    } | Select-Object -First 1
if (!$certificate) { throw 'A valid code-signing certificate with a private key is required.' }
if ($PSCmdlet.ShouldProcess($target.FullName, 'Sign with Authenticode and verify the timestamp')) {
    $null = Set-AuthenticodeSignature -LiteralPath $target.FullName -Certificate $certificate -HashAlgorithm SHA256 -TimestampServer $TimestampServer.AbsoluteUri
    $signature = Get-AuthenticodeSignature -LiteralPath $target.FullName
    if ($signature.Status -ne 'Valid' -or !$signature.TimeStamperCertificate -or $signature.SignerCertificate.Thumbprint -ne $Thumbprint) {
        throw 'Signature or timestamp verification failed. Do not distribute this file.'
    }
    Get-FileHash -LiteralPath $target.FullName -Algorithm SHA256
}
