[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$Installer,
    [Parameter(Mandatory)][string]$Executable,
    [Parameter(Mandatory)][ValidatePattern('^[a-fA-F0-9]{64}$')][string]$ExpectedSHA256,
    [Parameter(Mandatory)][ValidatePattern('^[a-fA-F0-9]{40}$')][string]$Publisher
)
$ErrorActionPreference = 'Stop'
if ((Get-FileHash -LiteralPath $Installer -Algorithm SHA256).Hash -ne $ExpectedSHA256) {
    throw 'The published installer digest does not match.'
}
foreach ($path in @($Installer,$Executable)) {
    $target = Get-Item -LiteralPath $path
    if ($target.Extension -ne '.exe' -or ($target.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
        throw 'Expected a regular executable.'
    }
    $signature = Get-AuthenticodeSignature -LiteralPath $target.FullName
    if ($signature.Status -ne 'Valid' -or !$signature.TimeStamperCertificate -or
        $signature.SignerCertificate.Thumbprint -ne $Publisher) {
        throw 'Stable release blocked. Check the publisher and timestamp.'
    }
}
Write-Output 'Verified both signatures, timestamps and installer digest.'
