using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;

// DXGI exposes dedicated video memory as SIZE_T. Win32_VideoController.AdapterRAM
// cannot represent cards with 4 GiB or more.
static class VideoMemory {
    [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)]
    struct Description {
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst=128)] public string Name;
        public uint Vendor, Device, SubSystem, Revision;
        public UIntPtr DedicatedVideo, DedicatedSystem, SharedSystem;
        public long Luid;
    }

    [DllImport("dxgi.dll", ExactSpelling=true)]
    static extern int CreateDXGIFactory(ref Guid iid, out IntPtr factory);
    [UnmanagedFunctionPointer(CallingConvention.StdCall)]
    delegate int EnumAdapters(IntPtr factory, uint n, out IntPtr adapter);
    [UnmanagedFunctionPointer(CallingConvention.StdCall)]
    delegate int GetDesc(IntPtr adapter, out Description desc);
    static T Method<T>(IntPtr instance, int index) where T:class {
        var address=Marshal.ReadIntPtr(Marshal.ReadIntPtr(instance),index*IntPtr.Size);
        return (T)(object)Marshal.GetDelegateForFunctionPointer(address,typeof(T));
    }

    internal static Dictionary<string,int> Read(){
        var memory=new Dictionary<string,int>();
        var id=new Guid("7b7166ec-21c7-44ae-b21a-c9ae321ae369");
        IntPtr factory;
        if(CreateDXGIFactory(ref id,out factory)!=0)return memory;
        try{
            var enumerate=Method<EnumAdapters>(factory,7);
            for(uint i=0;i<32;i++){
                IntPtr adapter;
                if(enumerate(factory,i,out adapter)!=0)break;
                try{
                    Description d;
                    if(Method<GetDesc>(adapter,8)(adapter,out d)!=0)continue;
                    string platform=d.Vendor==0x10de?"nvidia":d.Vendor==0x1002?"amd":null;
                    if(platform==null)continue;
                    int gib=(int)Math.Round(d.DedicatedVideo.ToUInt64()/1073741824d);
                    if(!memory.ContainsKey(platform)||memory[platform]<gib)memory[platform]=gib;
                }finally{Marshal.Release(adapter);}
            }
        }finally{Marshal.Release(factory);}
        return memory;
    }
}
