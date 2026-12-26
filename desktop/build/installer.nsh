; HexRush v0.4.0 · NSIS 自定义安装步骤
; 一键安装器以管理员权限运行：自动放行“同一局域网联机”所需的入站端口，
; 避免房主/玩家首次联机时被 Windows Defender 防火墙拦截或弹出额外询问。

!macro customInstall
  DetailPrint "正在放行 HexRush 局域网联机端口..."
  ; 端口被占用时主机会在 18443 / 19443 / 18088 起连续顺延最多 20 个，这里一并放行对应范围。
  nsExec::ExecToLog 'netsh advfirewall firewall add rule name="HexRush LAN TCP" dir=in action=allow protocol=TCP localport=18443-18463,19443-19463,18088-18108 profile=any enable=yes'
  nsExec::ExecToLog 'netsh advfirewall firewall add rule name="HexRush LAN Discovery UDP" dir=in action=allow protocol=UDP localport=47821 profile=any enable=yes'
!macroend

!macro customUnInstall
  DetailPrint "正在移除 HexRush 防火墙规则..."
  nsExec::ExecToLog 'netsh advfirewall firewall delete rule name="HexRush LAN TCP"'
  nsExec::ExecToLog 'netsh advfirewall firewall delete rule name="HexRush LAN Discovery UDP"'
!macroend
