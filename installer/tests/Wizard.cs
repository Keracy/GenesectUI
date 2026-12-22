using System;
using System.IO;
using System.Drawing;
using System.Windows.Forms;
using System.Reflection;
using System.Linq;

// Load the built wizard with its own framework and exercise the real archive extraction.
class WizardTest {
    const BindingFlags Flags = BindingFlags.Instance | BindingFlags.NonPublic | BindingFlags.Public;
    [STAThread]
    static void Main(string[] args) {
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        var assembly = Assembly.LoadFile(Path.GetFullPath(args[0]));
        var t = assembly.GetType("Setup");
        using(var form = (Form)Activator.CreateInstance(t)){
            form.ShowInTaskbar=false;
            form.Opacity=0;
            form.Show();
            try {
                t.GetMethod("Detect").Invoke(form,null);
                foreach(var name in new[]{"gpuInfo","total"})
                    Console.WriteLine(((Label)t.GetField(name,Flags).GetValue(form)).Text);
                foreach(var step in new[]{0,1}){
                    t.GetMethod("ShowPage",Flags).Invoke(form,new object[]{step});
                    using(var bitmap = new Bitmap(form.Width,form.Height)){
                        form.DrawToBitmap(bitmap,new Rectangle(0,0,form.Width,form.Height));
                        bitmap.Save(Path.Combine(args[1],"install-step"+step+".png"));
                    }
                }
                var categories=(System.Collections.Generic.Dictionary<string,Button>)t.GetField("categories",Flags).GetValue(form);
                var options=(System.Collections.Generic.Dictionary<string,CheckBox>)t.GetField("boxes",Flags).GetValue(form);
                var manual=(Button)t.GetField("advancedMode",Flags).GetValue(form);
                var recommended=(Button)t.GetField("recommendedMode",Flags).GetValue(form);
                var gpu=(ComboBox)t.GetField("gpu",Flags).GetValue(form);
                var memory=(System.Collections.Generic.Dictionary<string,int>)t.GetField("videoMemory",Flags).GetValue(form);
                var total=(Label)t.GetField("total",Flags).GetValue(form);
                Func<string[]> selection=()=>(string[])t.GetProperty("Selection",Flags).GetValue(form,null);
                if(selection().Length!=5 || categories.Values.Any(b=>b.Visible))
                    throw new Exception("Expected recommended mode");
                foreach(int gib in new[]{0,2,4,6,8,12,15,16,24,32}){
                    memory["nvidia"]=gib;
                    memory["amd"]=gib;
                    gpu.SelectedIndex=gib%2;
                    recommended.PerformClick();
                    var qwen=gib>=16?"q35":"prompt";
                    if(!selection().SequenceEqual(new[]{"wai","control","pose","tagger",qwen}))
                        throw new Exception("Wrong recommended set for "+gib);
                    var size=total.Text;
                    manual.PerformClick();
                    if(selection().Length!=7 || !options[qwen].Checked || size!=total.Text)
                        throw new Exception("Advanced mode changed default download");
                }
                foreach(var category in categories){
                    category.Value.PerformClick();
                    using(var bitmap = new Bitmap(form.Width,form.Height)){
                        form.DrawToBitmap(bitmap,new Rectangle(0,0,form.Width,form.Height));
                        bitmap.Save(Path.Combine(args[1],"guide-"+category.Key+".png"));
                    }
                    int count=0;
                    foreach(var cb in options.Values)if(cb.Visible)count++;
                    Console.WriteLine(category.Key+" rows "+count);
                    if(count==0 || count>7)throw new Exception("Invalid category layout");
                }
                options["depthBase"].Checked=true;
                if(options["depth"].Checked)throw new Exception("Two depth models selected");
                options["wan5"].Checked=true;
                options["pixai"].Checked=false;
                options["wd"].Checked=true;
                recommended.PerformClick();
                if(selection().Length!=5 || selection().Contains("wan5") || options.Values.Any(c=>c.Visible))
                    throw new Exception("Advanced selection leaked into recommendation");
                manual.PerformClick();
                if(!selection().Contains("wan5") || !selection().Contains("wd") || options["pixai"].Checked)
                    throw new Exception("Lost custom selection");
                ((Button)t.GetField("clear",Flags).GetValue(form)).PerformClick();
                if(selection().Length!=0)throw new Exception("Cannot skip model downloads");
                recommended.PerformClick();
                form.GetType().GetMethod("Detect").Invoke(form,null);
                if(gpu.SelectedIndex<0)gpu.SelectedIndex=0;
                Console.WriteLine("Recommended set OK");
                t.GetMethod("ShowPage",Flags).Invoke(form,new object[]{2});
                var progress=t.GetMethod("Progress",Flags);
                foreach(string mode in new[]{"loading","waiting","retry"}){
                    string detail=mode=="loading"?"Загрузка · 12.4 МиБ/с":
                        mode=="waiting"?"Нет данных 12 с · переподключение через 8 с":
                        "Повтор через 2 с · попытка 3 из 8 · Нет данных от сервера";
                    progress.Invoke(form,new object[]{38,"6/17 · waiIllustriousSDXL_v170.safetensors",
                        "2765.5 из 6616.6 МиБ · "+detail,417});
                    var bar=(Panel)t.GetField("fileBar",Flags).GetValue(form);
                    if(!bar.Visible || bar.Width!=246)throw new Exception("Invalid download progress");
                    using(var bitmap = new Bitmap(form.Width,form.Height)){
                        form.DrawToBitmap(bitmap,new Rectangle(0,0,form.Width,form.Height));
                        bitmap.Save(Path.Combine(args[1],"download-"+mode+".png"));
                    }
                }
                Console.WriteLine("Transfer UI OK");
                if(args.Length==3 && args[2]=="--ui")return;
                t.GetMethod("ExtractBootstrap",Flags).Invoke(form,null);
                var scratch=(string)t.GetField("scratch",Flags).GetValue(form);
                if(!File.Exists(Path.Combine(scratch,"python.exe")))throw new Exception("missing Python");
                Console.WriteLine("Bootstrap OK");
                var location=(TextBox)t.GetField("folder",Flags).GetValue(form);
                var nav=(Button)t.GetField("next",Flags).GetValue(form);
                t.GetMethod("ShowPage",Flags).Invoke(form,new object[]{0});
                var longStage=Path.Combine(scratch,new string('x',192-scratch.Length)+".installing");
                Directory.CreateDirectory(longStage);
                File.WriteAllText(Path.Combine(longStage,"setup.json"),"[]");
                location.Text=longStage;
                if(!total.Text.Contains("короткий путь"))throw new Exception("Long location was not flagged");
                var testApp=Path.Combine(scratch,"Genesect");
                var stage=testApp+".installing";
                Directory.CreateDirectory(stage);
                File.WriteAllText(Path.Combine(stage,"setup.json"),"[]");
                location.Text=stage;
                nav.PerformClick();
                if(nav.Text!="Продолжить" || (string)t.GetField("destination",Flags).GetValue(form)!=testApp)
                    throw new Exception("Staging folder not recognized");
                foreach(string file in new[]{"Genesect.exe",@"Backend\ComfyUI\main.py",@"Backend\python_embeded\python.exe"}){
                    string path=Path.Combine(testApp,file);
                    Directory.CreateDirectory(Path.GetDirectoryName(path));
                    File.WriteAllText(path,"fixture");
                }
                t.GetMethod("ShowPage",Flags).Invoke(form,new object[]{0});
                location.Text=testApp;
                nav.PerformClick();
                if(nav.Text!="Добавить модели" || ((ComboBox)t.GetField("gpu",Flags).GetValue(form)).Enabled)
                    throw new Exception("Existing app not recognized");
                Console.WriteLine("Resume and models-only UI OK");
                if(args.Length==3) {
                    var target=Path.GetFullPath(args[2]);
                    if(Directory.Exists(target))throw new Exception("Test directory already present");
                    t.GetMethod("ShowPage",Flags).Invoke(form,new object[]{0});
                    ((TextBox)t.GetField("folder",Flags).GetValue(form)).Text=target;
                    ((CheckBox)t.GetField("shortcut",Flags).GetValue(form)).Checked=false;
                    var next=(Button)t.GetField("next",Flags).GetValue(form);
                    next.PerformClick();
                    manual.PerformClick();
                    var boxes=(System.Collections.Generic.Dictionary<string,CheckBox>)t.GetField("boxes",Flags).GetValue(form);
                    foreach(var box in boxes.Values)box.Checked=false;
                    next.PerformClick();
                    var status=(Label)t.GetField("status",Flags).GetValue(form);
                    string last="";
                    while((bool)t.GetField("running",Flags).GetValue(form)){
                        Application.DoEvents();
                        if(last!=status.Text){last=status.Text;Console.WriteLine(last);}
                        System.Threading.Thread.Sleep(300);
                    }
                    if(!(bool)t.GetField("success",Flags).GetValue(form)){
                        Console.Error.WriteLine(status.Text); Environment.ExitCode=1;
                    }else Console.WriteLine("Installed to "+target);
                }
            }finally{form.Close();}
        }
    }
}
