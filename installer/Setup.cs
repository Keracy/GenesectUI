using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Management;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;

class Package {
    public long size { get; set; }
    public string path { get; set; }
    public string url { get; set; }
}
class Model {
    public string id { get; set; }
    public string name { get; set; }
    public string category { get; set; }
    public string description { get; set; }
    public bool recommended { get; set; }
    public string[] parts { get; set; }
    public int vram { get; set; }
    public string[] files { get; set; }
}
class Catalog {
    public Dictionary<string, Package[]> gpu { get; set; }
    public Dictionary<string, Package> files { get; set; }
    public Model[] models { get; set; }
    public static Catalog Load() {
        using (var stream = Assembly.GetExecutingAssembly().GetManifestResourceStream("catalog.json"))
        using (var sr = new StreamReader(stream))
            return new JavaScriptSerializer().Deserialize<Catalog>(sr.ReadToEnd());
    }
}

class Setup : Form {
    static readonly Color Bg = Color.FromArgb(29,29,32), PanelColor = Color.FromArgb(39,39,43),
        Accent = Color.FromArgb(255,144,144), TextColor = Color.FromArgb(245,242,243),
        Dim = Color.FromArgb(186,185,194), Border = Color.FromArgb(62,62,69);
    readonly Catalog catalog = Catalog.Load();
    readonly Panel[] pages = {new Panel(),new Panel(),new Panel()};
    readonly Dictionary<string,CheckBox> boxes = new Dictionary<string,CheckBox>();
    readonly Dictionary<string,Panel> rows = new Dictionary<string,Panel>();
    readonly Dictionary<string,Button> categories = new Dictionary<string,Button>();
    Dictionary<string,int> videoMemory = new Dictionary<string,int>();
    string category="image";
    bool advanced, changingSelection, customized;
    Button recommendedMode, advancedMode, clear;
    readonly Panel summary = new Panel();
    Label summaryHint, lowMemoryWarning;
    readonly Dictionary<string,Panel> summaries = new Dictionary<string,Panel>();
    Label modelHint, modelNotes, selectedCount;
    int Vram {get {int n;return gpu.SelectedIndex>=0 && videoMemory.TryGetValue(Backend,out n)?n:0;}}
    readonly Label[] steps = new Label[3];
    readonly string scratch = Path.Combine(Path.GetTempPath(), "Genesect-" + Guid.NewGuid().ToString("N"));
    readonly string exe = Assembly.GetExecutingAssembly().Location;
    readonly ComboBox gpu = new ComboBox();
    readonly TextBox folder = new TextBox();
    Label gpuInfo, total, status, title, note, notice, folderHint;
    Button next, previous;
    CheckBox shortcut;
    Panel bar, fileBar;
    Label detail, filePercent, overall;
    readonly Stopwatch elapsed = new Stopwatch();
    readonly Timer clock = new Timer {Interval=1000};
    const int MaxDestinationLength=100;
    int page;
    bool running, success, cancelled, modelsOnly, resuming;
    string destination;
    string Backend {get {return gpu.SelectedIndex == 1 ? "amd" : "nvidia";}}
    string[] Selection {get {
        return advanced ? boxes.Where(x=>x.Value.Checked).Select(x=>x.Key).ToArray()
                        : Recommended().Select(m=>m.id).ToArray();
    }}

    static Font Face(float size, bool bold) {
        return new Font("Segoe UI",size,bold ? FontStyle.Bold : FontStyle.Regular,GraphicsUnit.Pixel);
    }
    static T Put<T>(Control parent,T c,int x,int y,int w,int h) where T:Control {
        c.SetBounds(x,y,w,h);
        parent.Controls.Add(c);
        return c;
    }
    static Label Caption(Control p,string s,int x,int y,int w,int h,float size=14,bool bold=false,bool dim=false){
        var l = new Label {Text=s,AutoEllipsis=true,TextAlign=ContentAlignment.MiddleLeft,
            Font=Face(size,bold),UseMnemonic=false,ForeColor=dim?Dim:TextColor};
        return Put(p,l,x,y,w,h);
    }
    static Button ActionButton(Control p,string text,int x,int y,int width,EventHandler action){
        var b = new Button {FlatStyle=FlatStyle.Flat,Text=text,BackColor=PanelColor,ForeColor=TextColor,
            Font=Face(14,true),Cursor=Cursors.Hand};
        b.FlatAppearance.BorderColor=Border;
        b.Click+=action;
        return Put(p,b,x,y,width,38);
    }
    static string SizeText(long n){return (n/1073741824d).ToString("0.0")+" ГиБ";}
    public Setup(){
        Text="Установка Genesect";
        Icon=Icon.ExtractAssociatedIcon(exe);
        AutoScaleMode=AutoScaleMode.None;
        ClientSize=new Size(650,662);
        FormBorderStyle=FormBorderStyle.FixedSingle;
        StartPosition=FormStartPosition.CenterScreen;
        MaximizeBox=false;
        Font=Face(14,false);
        BackColor=Bg;
        ForeColor=TextColor;
        Put(this,new PictureBox {Image=Icon.ToBitmap(),SizeMode=PictureBoxSizeMode.Zoom},25,16,36,36);
        Caption(this,"Genesect",70,12,135,44,21,true);
        string[] labels={"1   Система","2   Модели","3   Установка"};
        for(int i=0;i<3;i++)steps[i]=Caption(this,labels[i],267+122*i,18,119,32,14,true);
        Put(this,new Panel{BackColor=Border},0,66,650,1);
        foreach(var p in pages)Put(this,p,26,78,598,502);
        Put(this,new Panel{BackColor=Border},0,585,650,1);
        previous=ActionButton(this,"Назад",365,604,92,(s,e)=>ShowPage(0));
        next=ActionButton(this,"Далее",470,604,154,Next);
        next.BackColor=Accent;
        next.ForeColor=Bg;
        next.FlatAppearance.BorderSize=0;
        total=Caption(this,"",23,590,333,64,13,false,true);
        SystemPage();
        ModelsPage();
        ProgressPage();
        ShowPage(0);
        FormClosing+=(s,e)=>{if(running){e.Cancel=true;CancelInstall();}};
    }
    void SystemPage(){
        var p=pages[0];
        Caption(p,"Где установить Genesect?",0,2,590,44,24,true);
        Caption(p,"Видеокарта",0,58,590,28,15,true);
        gpuInfo=Caption(p,"Поиск видеокарты…",0,87,590,40,14,false,true);
        gpu.DropDownStyle=ComboBoxStyle.DropDownList;
        gpu.FlatStyle=FlatStyle.Flat;
        gpu.BackColor=PanelColor;
        gpu.ForeColor=TextColor;
        gpu.Font=Face(16,false);
        gpu.Items.AddRange(new object[]{"NVIDIA    ·    CUDA 12.8","AMD Radeon    ·    ROCm 7.2.1"});
        Put(p,gpu,3,135,590,34);
        gpu.SelectedIndexChanged+=(s,e)=>RefreshSize();
        note=Caption(p,"",0,168,594,55,13,false,true);
        Caption(p,"Папка установки",0,236,590,27,15,true);
        var field=Put(p,new Panel{BackColor=PanelColor},3,271,479,38);
        folder.Text=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),"Genesect");
        folder.BackColor=PanelColor;
        folder.ForeColor=TextColor;
        folder.BorderStyle=BorderStyle.None;
        Put(field,folder,10,9,457,22);
        ActionButton(p,"Обзор…",491,271,103,delegate{
            using(var d=new FolderBrowserDialog{Description="Выберите папку Genesect или каталог для установки"}){
                if(d.ShowDialog(this)==DialogResult.OK)
                    folder.Text=IsInstalled(d.SelectedPath) || IsStaging(d.SelectedPath)
                        ? d.SelectedPath : Path.Combine(d.SelectedPath,"Genesect");
            }
        });
        folderHint=Caption(p,"",0,311,598,44,13,false,true);
        shortcut=Put(p,new CheckBox{Text="  Создать ярлык на рабочем столе",Checked=true},4,366,584,28);
        Caption(p,"Python и ComfyUI входят в установщик. Для загрузки пакетов и моделей нужен интернет. Если WebView2 или Visual C++ отсутствуют, мастер установит их с сайта Microsoft.",0,412,590,79,14,false,true);
        folder.TextChanged+=(s,e)=>RefreshSize();
    }
    static bool IsInstalled(string path){
        return File.Exists(Path.Combine(path,"Genesect.exe")) &&
               File.Exists(Path.Combine(path,@"Backend\python_embeded\python.exe")) &&
               File.Exists(Path.Combine(path,@"Backend\ComfyUI\main.py"));
    }
    static bool IsStaging(string path){
        return path.EndsWith(".installing",StringComparison.OrdinalIgnoreCase) && File.Exists(Path.Combine(path,"setup.json"));
    }
    string TargetPath(){
        var path=folder.Text.Trim().TrimEnd('\\','/');
        return IsStaging(path)?path.Substring(0,path.Length-".installing".Length):path;
    }
    static long Remaining(Package item,string file,string suffix){
        var info=new FileInfo(file);
        if(!info.Exists && item.path!=null && item.path.StartsWith("AI_Models/",StringComparison.Ordinal)){
            var kind=info.Directory.Name;
            var folders=kind=="checkpoints"?new[]{"checkpoints","diffusion_models"}:
                kind=="text_encoders"?new[]{"text_encoders","clip"}:kind=="vae"?new[]{"vae"}:new string[0];
            foreach(var folder in folders){
                var legacy=new FileInfo(Path.Combine(info.Directory.Parent.Parent.FullName,"Backend","ComfyUI","models",folder,info.Name));
                if(legacy.Exists){info=legacy;break;}
            }
        }
        if(!info.Exists)info=new FileInfo(file+suffix);
        return info.Exists ? Math.Max(0,item.size-info.Length) : item.size;
    }
    public void Detect(){
        var names=new List<string>();
        bool amd=false,nv=false;
        try{
            using(var q=new ManagementObjectSearcher("SELECT Name, PNPDeviceID FROM Win32_VideoController"))
            using(var data=q.Get()){
                foreach(ManagementObject obj in data){
                    string name=Convert.ToString(obj["Name"]),id=Convert.ToString(obj["PNPDeviceID"]).ToUpperInvariant();
                    names.Add(name);
                    nv|=id.Contains("VEN_10DE") || name.ToUpperInvariant().Contains("NVIDIA");
                    amd|=id.Contains("VEN_1002") || name.ToUpperInvariant().Contains("RADEON");
                }
            }
        }catch(ManagementException){}catch(COMException){}catch(UnauthorizedAccessException){}
        try{videoMemory=VideoMemory.Read();}
        catch(DllNotFoundException){}catch(EntryPointNotFoundException){}catch(COMException){}
        nv|=videoMemory.ContainsKey("nvidia");
        amd|=videoMemory.ContainsKey("amd");
        gpuInfo.Text=names.Count>0 ? string.Join("  ·  ",names) : "Проверьте выбор платформы вручную.";
        gpu.SelectedIndex=nv?0:amd?1:-1;
        RefreshSize();
    }
    Model LargeQwen {get {return catalog.models.First(m=>m.id=="q35");}}
    Model SuggestedQwen(){
        return Vram>=LargeQwen.vram ? LargeQwen : catalog.models.First(m=>m.id=="prompt");
    }
    IEnumerable<Model> Recommended(){
        var suggested=SuggestedQwen();
        return catalog.models.Where(m=>m.recommended || m==suggested);
    }
    void SetAdvancedSelection(IEnumerable<string> ids){
        var selected=new HashSet<string>(ids);
        changingSelection=true;
        foreach(var pair in boxes)pair.Value.Checked=selected.Contains(pair.Key);
        changingSelection=false;
    }
    static void Highlight(Button button,bool on){
        button.ForeColor=on?Accent:Dim;
        button.BackColor=on?Color.FromArgb(65,41,44):PanelColor;
    }
    void ModelsPage(){
        var p=pages[1];
        recommendedMode=ActionButton(p,"Рекомендуемый набор",2,2,223,delegate{ShowMode(false);});
        advancedMode=ActionButton(p,"Расширенный режим",229,2,214,delegate{ShowMode(true);});
        clear=ActionButton(p,"Снять всё",484,2,110,delegate{
            customized=true;
            SetAdvancedSelection(new string[0]);
            RefreshSize();
        });
        Put(p,summary,0,45,598,457);
        summaryHint=Caption(summary,"",0,0,594,39,14,true);
        lowMemoryWarning=Caption(summary,"Для 8B желательно 8 ГиБ видеопамяти. Если памяти мало, выберите 4B или меньше в разделе Qwen.",0,366,594,86,14,false,true);
        string[] groups={"image","control","reference","tags","qwen","video"};
        string[] labels={"Генерация","ControlNet","Разметка","Теги","Qwen","Видео"};
        int[] left={2,117,231,342,424,506,598};
        for(int i=0;i<groups.Length;i++){
            string key=groups[i];
            var tab=ActionButton(p,labels[i],left[i],50,left[i+1]-left[i]-4,delegate{ShowCategory(key);});
            tab.Height=31;
            tab.FlatAppearance.BorderSize=0;
            categories[key]=tab;
        }
        modelHint=Caption(p,"",0,83,465,30,13,false,true);
        selectedCount=Caption(p,"",466,83,128,30,13,true);
        selectedCount.TextAlign=ContentAlignment.MiddleRight;
        foreach(var m in catalog.models){
            string sizeText=SizeText(m.files.Sum(k=>catalog.files[k].size));
            if(m.recommended || m.category=="qwen"){
                var card=Put(summary,new Panel{BackColor=PanelColor},2,0,592,60);
                summaries[m.id]=card;
                Put(card,new Panel{BackColor=Accent},0,12,3,36);
                Caption(card,m.name,15,5,475,25,16,true);
                Caption(card,sizeText,490,5,86,25,14,true).TextAlign=ContentAlignment.MiddleRight;
                Caption(card,m.description,15,29,568,24,14,false,true);
            }
            if(m.parts!=null)continue;
            var row=Put(p,new Panel {BackColor=PanelColor,Visible=false,Cursor=Cursors.Hand},2,0,592,44);
            rows[m.id]=row;
            var cb=Put(row,new CheckBox {Text="  "+m.name,
                Cursor=Cursors.Hand,Font=Face(14,true)},12,2,340,21);
            boxes[m.id]=cb;
            Caption(row,m.description,37,21,548,20,13,false,true);
            var memory=Caption(row,"",353,2,143,21,13);
            memory.TextAlign=ContentAlignment.MiddleRight;
            memory.Name="memory";
            Caption(row,sizeText,497,2,86,21,13,true).TextAlign=ContentAlignment.MiddleRight;
            EventHandler toggle=(s,e)=>cb.Checked=!cb.Checked;
            foreach(Control c in row.Controls)if(c!=cb)c.Click+=toggle;
            row.Click+=toggle;
            cb.CheckedChanged+=(s,e)=>{
                row.BackColor=cb.Checked?Color.FromArgb(65,41,44):PanelColor;
                if(changingSelection)return;
                customized=true;
                if(cb.Checked && (m.id=="depth" || m.id=="depthBase"))
                    boxes[m.id=="depth"?"depthBase":"depth"].Checked=false;
                RefreshSize();
            };
        }
        modelNotes=Caption(p,"",0,438,598,61,13,false,true);
    }
    void ShowMode(bool manual){
        advanced=manual;
        pages[1].SuspendLayout();
        Highlight(recommendedMode,!manual);
        Highlight(advancedMode,manual);
        recommendedMode.Width=manual?223:294;
        advancedMode.Left=recommendedMode.Right+4;
        advancedMode.Width=manual?214:294;
        clear.Visible=modelHint.Visible=modelNotes.Visible=selectedCount.Visible=manual;
        foreach(var tab in categories.Values)tab.Visible=manual;
        summary.Visible=!manual;
        if(manual){
            if(!customized)SetAdvancedSelection(Recommended().SelectMany(m=>m.parts??new[]{m.id}));
            ShowCategory(category);
        }else{
            foreach(var row in rows.Values)row.Visible=false;
            var chosen=Recommended().ToArray();
            foreach(var card in summaries.Values)card.Visible=false;
            int y=40;
            foreach(var m in chosen){
                var card=summaries[m.id];
                card.Top=y;
                card.Visible=true;
                y+=65;
            }
            var qwen=SuggestedQwen();
            string pick=qwen.name.Split('·')[0].Trim();
            summaryHint.Text=(Vram>0?"Видеопамять "+Vram+" ГиБ":"Видеопамять не определена")+"   ·   Ассистент "+pick;
            lowMemoryWarning.Visible=Vram>0 && Vram<qwen.vram;
        }
        pages[1].ResumeLayout();
        RefreshSize();
    }
    void ShowCategory(string key){
        category=key;
        var suggested=SuggestedQwen();
        foreach(var tab in categories)Highlight(tab.Value,tab.Key==key);
        int y=114;
        foreach(var m in catalog.models){
            if(m.parts!=null)continue;
            var row=rows[m.id];
            row.Visible=m.category==key;
            if(m.category!=key)continue;
            row.Top=y;
            y+=46;
            var tag=row.Controls["memory"];
            tag.ForeColor=m==suggested?Accent:Dim;
            tag.Text=m.category=="qwen" ? (m==suggested?"★  ":"")+
                (m.vram==0?"до 4 ГиБ VRAM":"от "+m.vram+" ГиБ VRAM") : "";
        }
        if(key=="qwen"){
            modelHint.Text=(Vram>0?"Видеопамять "+Vram+" ГиБ":"Видеопамять неизвестна")+
                "   ·   ★  В наборе "+suggested.name.Split('·')[0].Trim();
            modelNotes.Text="Для ассистента достаточно одной модели. При нехватке видеопамяти выберите меньшую. Если отметите несколько, их можно переключать в Genesect.";
        }else if(key=="control"){
            modelHint.Text="Управление генерацией по картам позы и глубины";
            modelNotes.Text="Для Anima выберите LLLite, для WAI и NoobAI — Union или две отдельные модели. Для построения карт по фото выберите модели в разделе «Разметка».";
        }else if(key=="reference"){
            modelHint.Text="Разметка референсов для ControlNet";
            modelNotes.Text="Для позы выберите DWPose или SDPose, для глубины — Small или Base. Если обе версии глубины уже установлены, используется Base.";
        }else if(key=="tags"){
            modelHint.Text="Распознавание тегов и поиск похожих художников";
            modelNotes.Text="Для тегов достаточно PixAI или WD. Если установлены оба, результаты объединяются. Для поиска художников добавьте Kaloscope.";
        }else if(key=="image"){
            modelHint.Text="Для генерации изображений достаточно одной модели";
            modelNotes.Text="WAI и NoobAI работают с ControlNet для SDXL. В комплекты Anima и MOSS-Image входят энкодер и VAE. Общие файлы скачиваются один раз.";
        }else{
            modelHint.Text="Дополнительные модели для видео";
            modelNotes.Text="Наборы уже включают нужные энкодеры и VAE. При выборе двух моделей одного семейства общие файлы загружаются один раз.";
        }
        modelNotes.Top=y+2;
    }
    void ProgressPage(){
        var p=pages[2];
        title=Caption(p,"Установка Genesect",0,32,590,55,25,true);
        Caption(p,"Общий прогресс",0,100,340,26,14,true);
        overall=Caption(p,"",433,100,160,26,14,true);
        overall.TextAlign=ContentAlignment.MiddleRight;
        var track=Put(p,new Panel{BackColor=Border},3,135,590,7);
        bar=Put(track,new Panel{BackColor=Accent},0,0,1,7);
        status=Caption(p,"",0,160,592,74,15);
        var fileTrack=Put(p,new Panel{BackColor=Border,Visible=false},3,236,590,5);
        fileBar=Put(fileTrack,new Panel{BackColor=TextColor},0,0,1,5);
        detail=Caption(p,"",0,247,518,60,14,false,true);
        filePercent=Caption(p,"",518,247,76,60,14,true);
        filePercent.TextAlign=ContentAlignment.MiddleRight;
        notice=Caption(p,"",0,323,592,144,14,false,true);
        clock.Tick+=(s,e)=>total.Text="Прошло   "+elapsed.Elapsed.ToString(@"hh\:mm\:ss");
    }
    void Progress(int percent,string message,string extra,int fraction){
        status.Text=message;
        if(percent>=0){
            bar.Width=bar.Parent.Width*percent/100;
            overall.Text=percent+"%";
        }
        detail.Text=extra;
        fileBar.Parent.Visible=fraction>=0;
        filePercent.Text=fraction<0?"":(fraction/10.0).ToString("0.0")+"%";
        if(fraction>=0)fileBar.Width=fileBar.Parent.Width*fraction/1000;
    }
    void RefreshSize(){
        if(page==2){total.Text="";return;}
        if(page==0){
            modelsOnly=resuming=false;
            try{
                var path=TargetPath();
                if(path.Length>3 && path[1]==':' && path[2]=='\\'){
                    modelsOnly=IsInstalled(path);
                    resuming=!modelsOnly && IsStaging(path+".installing");
                }
            }catch(ArgumentException){}catch(NotSupportedException){}catch(PathTooLongException){}
            folderHint.Text=modelsOnly?"Genesect уже установлен. Можно добавить модели без переустановки и изменения настроек.":
                resuming?"Найдена незавершённая установка. Готовые файлы будут использованы повторно.":
                "Укажите новую папку или выберите установленный Genesect для добавления моделей.";
            shortcut.Enabled=gpu.Enabled=!modelsOnly;
        }
        if(gpu.SelectedIndex<0 && !modelsOnly){
            total.Text="Выберите платформу видеокарты";
            note.Text="Для генерации требуется совместимая видеокарта NVIDIA или AMD.";
            return;
        }
        note.Text=modelsOnly?"Платформа и установленные компоненты останутся без изменений.":
            (Vram>0?"Видеопамять "+Vram+" ГиБ. ":"")+(Backend=="amd" ?
            "Нужны Windows 11 и Radeon с поддержкой ROCm 7.2.1. Проверьте драйвер AMD." :
            "Нужен драйвер NVIDIA с поддержкой CUDA 12.8. Устанавливать CUDA Toolkit отдельно не нужно.");
        var selected=Selection;
        selectedCount.Text="Всего выбрано  "+selected.Length;
        var keys=catalog.models.Where(m=>selected.Contains(m.id)).SelectMany(m=>m.files).Distinct();
        if(modelsOnly || resuming){
            string path=page==0?TargetPath():destination;
            if(path.Length>MaxDestinationLength){
                total.Text="Укажите более короткий путь";
                return;
            }
            string app=modelsOnly?path:Path.Combine(path+".installing","app");
            long left=keys.Select(k=>catalog.files[k]).Sum(m=>Remaining(m,Path.Combine(app,m.path),modelsOnly?".genesect.part":".part"));
            if(resuming)left+=catalog.gpu[Backend].Sum(p=>Remaining(p,Path.Combine(path+".installing","downloads",Uri.UnescapeDataString(Path.GetFileName(p.url))),".part"));
            total.Text="Осталось скачать    "+SizeText(left);
            return;
        }
        long bytes=keys.Sum(k=>catalog.files[k].size)+catalog.gpu[Backend].Sum(p=>p.size);
        total.Text="Загрузка    "+SizeText(bytes)+"\r\nНужно на диске    "+SizeText(bytes+12L*1073741824);
    }
    void ShowPage(int n){
        page=n;
        if(n==1)ShowMode(advanced);
        for(int i=0;i<3;i++){pages[i].Visible=n==i;steps[i].ForeColor=n==i?Accent:Dim;}
        previous.Visible=n==1;
        next.Text=n==0?"Далее":n==1?(modelsOnly?"Добавить модели":resuming?"Продолжить":"Установить"):"Остановить";
        next.Enabled=true;
        RefreshSize();
    }
    void CancelInstall(){
        if(cancelled)return;
        cancelled=true;
        next.Enabled=false;
        notice.Text="Завершаем текущую операцию. Загруженные файлы сохранятся.";
        Directory.CreateDirectory(scratch);
        File.WriteAllText(Path.Combine(scratch,"cancel"),"");
    }
    void ExtractBootstrap(){
        Directory.CreateDirectory(scratch);
        using(var z=ZipFile.OpenRead(exe)){
            foreach(var item in z.Entries){
                if(!item.FullName.StartsWith("setup/",StringComparison.Ordinal))continue;
                if(item.FullName!="setup/"+Path.GetFileName(item.FullName))throw new InvalidDataException();
                item.ExtractToFile(Path.Combine(scratch,item.Name),true);
            }
        }
    }
    void Install(string platform,string[] models){
        ExtractBootstrap();
        var psi=new ProcessStartInfo(Path.Combine(scratch,"python.exe"),
            "-I -B -u -X utf8 install.py \""+exe+"\" \""+destination+"\" "+platform+
            (modelsOnly?" --models-only ":" ")+string.Join(" ",models)){
            UseShellExecute=false,CreateNoWindow=true,WorkingDirectory=scratch,
            RedirectStandardOutput=true,RedirectStandardError=true,StandardOutputEncoding=Encoding.UTF8,
            StandardErrorEncoding=Encoding.UTF8
        };
        using(var proc=Process.Start(psi)){
            var error=proc.StandardError.ReadToEndAsync();
            string line,last=null;
            while((line=proc.StandardOutput.ReadLine())!=null){
                int percent;
                var parts=line.Split(new[]{'\t'},4);
                if(parts.Length<2||!int.TryParse(parts[0],out percent))continue;
                if(percent==-2){last=parts[1];continue;}
                int fraction=parts.Length==4?int.Parse(parts[3]):-1;
                BeginInvoke((Action)delegate{
                    if(running)Progress(percent,parts[1],parts.Length>2?parts[2]:"",fraction);
                });
            }
            proc.WaitForExit();
            if(proc.ExitCode!=0)throw new Exception(last??error.Result);
        }
    }
    void AddShortcut(){
        Type shell=Type.GetTypeFromProgID("WScript.Shell");
        dynamic ws=Activator.CreateInstance(shell);
        string file=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory),"Genesect.lnk");
        if(File.Exists(file)){notice.Text+="\r\nСуществующий ярлык оставлен без изменений.";return;}
        dynamic link=ws.CreateShortcut(file);
        link.TargetPath=Path.Combine(destination,"Genesect.exe");
        link.WorkingDirectory=destination;
        link.Save();
    }
    async void Next(object sender,EventArgs e){
        if(page==2){
            if(running)CancelInstall();
            else if(success){
                try{Process.Start(new ProcessStartInfo(Path.Combine(destination,"Genesect.exe")){WorkingDirectory=destination});Close();}
                catch(Exception err){MessageBox.Show(this,err.Message,Text);}
            }else ShowPage(0);
            return;
        }
        try{
            if(page==0){
                RefreshSize();
                if(gpu.SelectedIndex<0 && !modelsOnly)throw new Exception("Выберите AMD или NVIDIA.");
                string input=TargetPath();
                if(!Path.IsPathRooted(input)||input.Length<4||input[1]!=':'||input[2]!='\\'||input.Contains("\""))
                    throw new Exception("Укажите полный путь на локальном диске.");
                destination=Path.GetFullPath(input);
                if(!modelsOnly && (Directory.Exists(destination)||File.Exists(destination)))
                    throw new Exception("Эта папка уже существует. Выберите новое имя, например Genesect-2.");
                if(destination.Length>MaxDestinationLength)throw new Exception("Укажите более короткий путь, например D:\\Genesect.");
                ShowPage(1);
                return;
            }
            var platform=Backend;
            var models=Selection;
            if(modelsOnly && models.Length==0)throw new Exception("Выберите хотя бы одну модель.");
            Directory.CreateDirectory(scratch);
            File.Delete(Path.Combine(scratch,"cancel"));
            running=true;
            cancelled=false;
            ShowPage(2);
            title.Text=modelsOnly?"Добавление моделей":resuming?"Продолжение установки":"Установка Genesect";
            Progress(0,"Подготовка установщика…","",-1);
            elapsed.Restart();
            clock.Start();
            notice.Text="Большие файлы загружаются частями. Если данные не поступают 45 секунд, мастер переподключится. При ограничении запросов он дождётся разрешения сервера.";
            try{
                await Task.Run(()=>Install(platform,models));
                success=true;
                title.Text=modelsOnly?"Модели готовы":"Genesect установлен";
                Progress(100,destination,"",-1);
                notice.Text=modelsOnly?"Если Genesect открыт, обновите список моделей в настройках."+
                    (models.Contains("wd") || models.Contains("depthBase")
                     ?" Для WD EVA02 и Depth Anything V2 Base нужна версия Genesect с поддержкой этих моделей.":""):
                    models.Any(id=>catalog.models.Any(m=>m.id==id && m.category=="image"))
                    ?"При первом запуске дождитесь подключения к ComfyUI."
                    :"Чтобы генерировать изображения, добавьте чекпоинт в AI_Models\\checkpoints и выберите его в настройках.";
                if(!modelsOnly && shortcut.Checked){
                    try{AddShortcut();}catch(Exception){notice.Text+="\r\nНе удалось создать ярлык. Запустите Genesect.exe из папки установки.";}
                }
                next.Text="Запустить";
            }catch(Exception err){
                title.Text=cancelled?"Установка остановлена":"Установка не завершена";
                Progress(-1,err.Message,"",-1);
                notice.Text=modelsOnly?"Для продолжения выберите те же модели и папку.\r\n"+destination:
                    "Чтобы повторить попытку, выберите ту же папку и платформу.\r\n"+destination+".installing";
                next.Text="К настройкам";
            }finally{clock.Stop();elapsed.Stop();running=false;next.Enabled=true;}
        }catch(Exception err){MessageBox.Show(this,err.Message,Text,MessageBoxButtons.OK,MessageBoxIcon.Information);}
    }
    protected override void OnFormClosed(FormClosedEventArgs e){
        clock.Dispose();
        if(Directory.Exists(scratch)){
            try{Directory.Delete(scratch,true);}catch(IOException){}catch(UnauthorizedAccessException){}
        }
        base.OnFormClosed(e);
    }
    [STAThread]
    static void Main(){
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        var window=new Setup();
        window.Shown+=async delegate{
            await Task.Yield();
            window.Detect();
        };
        Application.Run(window);
    }
}
