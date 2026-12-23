# Ami Terminal runs this after the user's profile. Their own prompt stays, with marks around it:
# commands (OSC 133), the folder (OSC 7) and Ami's own OSC 7133. "aid" tells this shell from others
# that run inside it.
if ($ExecutionContext.SessionState.LanguageMode -eq 'FullLanguage') {
    $global:__Ami = @{ Id = "$PID.$(Get-Random)"; Prompt = $function:prompt; Read = $function:PSConsoleHostReadLine }

    function global:__AmiMark([string]$Text) { "$([char]27)]$Text$([char]7)" }

    function global:prompt {
        $ok = $?
        $native = $global:LASTEXITCODE
        $code = if ($ok) { 0 } elseif ($native) { $native } else { 1 }
        $aid = "aid=$($global:__Ami.Id)"
        $marks = (__AmiMark "133;D;$code;$aid") + (__AmiMark "133;A;$aid")
        if ($PWD.Provider.Name -eq 'FileSystem') {
            $path = ($PWD.ProviderPath -replace '\\', '/').Split('/') | ForEach-Object { [Uri]::EscapeDataString($_) }
            $marks += __AmiMark "7;file://$([Environment]::MachineName)/$(($path -join '/').TrimStart('/'))"
        }
        $global:LASTEXITCODE = $native
        # The user's prompt may show $?, so it is made false again after a failure.
        if (-not $ok) { Write-Error '' -ErrorAction Ignore }
        $text = (& $global:__Ami.Prompt) -join ''
        $global:LASTEXITCODE = $native
        "$marks$text$(__AmiMark "133;B;$aid")"
    }

    if ($global:__Ami.Read) {
        function global:PSConsoleHostReadLine {
            $line = & $global:__Ami.Read
            if ("$line".Trim()) {
                [Console]::Write((__AmiMark "133;C;aid=$($global:__Ami.Id);cmdline_url=$([Uri]::EscapeDataString($line))"))
            }
            $line
        }
    }

    & {
        # Asking would load PSReadLine where it is off, as with a screen reader.
        $options = if (Get-Module PSReadLine) { Get-PSReadLineOption }
        [Console]::Write((__AmiMark "7133;$($global:__Ami.Id);S;PowerShell;$($options.HistorySavePath)"))
        # PSReadLine shows suggestions of its own: a second one would be in the way.
        if ($options.PredictionSource -and "$($options.PredictionSource)" -ne 'None') {
            [Console]::Write((__AmiMark "7133;$($global:__Ami.Id);N"))
        }
    }
}
