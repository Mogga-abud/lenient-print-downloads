; Lenient Print v0.2.3 - Inno Setup script
; NotionTech Uganda

[Setup]
AppName=Lenient Print
AppVersion=0.2.4
AppPublisher=NotionTech
AppPublisherURL=https://notiontech.co.ug
DefaultDirName={autopf}\Lenient Print
DefaultGroupName=Lenient Print
DisableProgramGroupPage=yes
PrivilegesRequired=admin
OutputDir=output
OutputBaseFilename=LenientPrint-Setup-v0.2.4
Compression=lzma2/ultra64
SolidCompression=yes
WizardStyle=modern
ArchitecturesInstallIn64BitMode=x64compatible
ArchitecturesAllowed=x64compatible
UninstallDisplayName=Lenient Print
SetupLogging=yes

[Languages]
Name: "english"; MessagesFile: "compiler:Default.isl"

[Files]
Source: "vendor\node.exe";               DestDir: "{app}"; Flags: ignoreversion
Source: "LenientPrintService.exe";       DestDir: "{app}"; Flags: ignoreversion
Source: "LenientPrintService.xml";       DestDir: "{app}"; Flags: ignoreversion
Source: "..\package.json";               DestDir: "{app}"; Flags: ignoreversion
Source: "..\package-lock.json";          DestDir: "{app}"; Flags: ignoreversion skipifsourcedoesntexist
Source: "..\.env";                       DestDir: "{app}"; Flags: ignoreversion
Source: "..\dist\*";                     DestDir: "{app}\dist";      Flags: ignoreversion recursesubdirs createallsubdirs
Source: "..\node_modules\*";             DestDir: "{app}\node_modules"; Flags: ignoreversion recursesubdirs createallsubdirs
Source: "..\public\*";                   DestDir: "{app}\public";    Flags: ignoreversion recursesubdirs createallsubdirs

[Dirs]
Name: "{app}\data"; Permissions: users-modify
Name: "{app}\logs"; Permissions: users-modify

[Run]
Filename: "http://127.0.0.1:9000/"; Description: "Open Lenient Print Dashboard"; Flags: postinstall shellexec nowait skipifsilent

[UninstallRun]
Filename: "{sys}\netsh.exe"; Parameters: "advfirewall firewall delete rule name=""Lenient Print - Outbound 9100"""; Flags: runhidden waituntilterminated; RunOnceId: "LpFwOut"
Filename: "{sys}\netsh.exe"; Parameters: "advfirewall firewall delete rule name=""Lenient Print - Inbound 9000"""; Flags: runhidden waituntilterminated; RunOnceId: "LpFwIn"
Filename: "{app}\LenientPrintService.exe"; Parameters: "stop";      Flags: runhidden waituntilterminated; RunOnceId: "LenientPrintSvcStop"
Filename: "{app}\LenientPrintService.exe"; Parameters: "uninstall"; Flags: runhidden waituntilterminated; RunOnceId: "LenientPrintSvcUninstall"

[UninstallDelete]
Type: filesandordirs; Name: "{app}\data"
Type: filesandordirs; Name: "{app}\logs"
Type: filesandordirs; Name: "{app}\public"
Type: dirifempty;     Name: "{app}"

[Code]
procedure AddFirewallRules();
var
  NodeExe: String;
  ResultCode: Integer;
  RuleName: String;
  Args: String;
begin
  NodeExe := ExpandConstant('{app}\node.exe');

  RuleName := 'Lenient Print - Outbound 9100';
  Args := 'advfirewall firewall add rule name="' + RuleName + '" dir=out action=allow program="' + NodeExe + '" protocol=TCP remoteport=9100 enable=yes profile=any';
  Exec('netsh', Args, '', SW_HIDE, ewWaitUntilTerminated, ResultCode);

  RuleName := 'Lenient Print - Inbound 9000';
  Args := 'advfirewall firewall add rule name="' + RuleName + '" dir=in action=allow program="' + NodeExe + '" protocol=TCP localport=9000 enable=yes profile=any';
  Exec('netsh', Args, '', SW_HIDE, ewWaitUntilTerminated, ResultCode);
end;

procedure ClearStaleQueue();
var
  QueueFile: String;
begin
  QueueFile := ExpandConstant('{app}\data\print-queue.json');
  if FileExists(QueueFile) then
    DeleteFile(QueueFile);
end;

procedure RewriteServiceXml();
var
  XmlPath: String;
  AnsiContent: AnsiString;
  UnicodeContent: String;
begin
  XmlPath := ExpandConstant('{app}\LenientPrintService.xml');
  if not FileExists(XmlPath) then Exit;

  if LoadStringFromFile(XmlPath, AnsiContent) then
  begin
    UnicodeContent := String(AnsiContent);
    StringChangeEx(UnicodeContent, 'E:\dev\lenient-print-service', ExpandConstant('{app}'), True);
    StringChangeEx(UnicodeContent, 'C:\Program Files\nodejs\node.exe', ExpandConstant('{app}\node.exe'), True);
    AnsiContent := AnsiString(UnicodeContent);
    SaveStringToFile(XmlPath, AnsiContent, False);
  end;
end;

procedure CurStepChanged(CurStep: TSetupStep);
var
  ResultCode: Integer;
begin
  if CurStep = ssPostInstall then
  begin
    RewriteServiceXml();
    AddFirewallRules();
    ClearStaleQueue();
    Exec(ExpandConstant('{app}\LenientPrintService.exe'), 'install', '', SW_HIDE, ewWaitUntilTerminated, ResultCode);
    Exec(ExpandConstant('{app}\LenientPrintService.exe'), 'start',   '', SW_HIDE, ewWaitUntilTerminated, ResultCode);
  end;
end;
