// An offline 360 degree survey of an original glaciated range.
// Positions and altitudes are in km. Horizontal radius grows exponentially,
// keeping angular resolution about constant from the hanging valley to the
// far skyline. The rock and snow are shaded in world space, not screen space.
#include <algorithm>
#include <atomic>
#include <cmath>
#include <cstdint>
#include <cstdlib>
#include <fstream>
#include <iostream>
#include <thread>
#include <vector>
using std::abs;
using std::min;
using std::max;
using std::sqrt;

constexpr float tau=6.283185307179586f;
float sat(float x){return max(0.f,min(x,1.f));}
float ease(float x){return x*x*(3.f-2.f*x);}
float smooth(float a,float b,float x){return ease(sat((x-a)/(b-a)));}
float mix(float a,float b,float t){return a+(b-a)*t;}
float sq(float a){return a*a;}
struct Vec {
    float x,y,z;
    Vec operator*(float l)const{return {x*l,y*l,z*l};}
    Vec operator+(Vec o)const{return {x+o.x,y+o.y,z+o.z};}
    Vec operator-(Vec o)const{return {x-o.x,y-o.y,z-o.z};}
    float dot(Vec o)const{return x*o.x+y*o.y+z*o.z;}
    Vec unit()const{return *this*(1.f/sqrt(dot(*this)));}
};
Vec mix(Vec a,Vec b,float t){return a+(b-a)*t;}
float hash(int x,int y){
    uint32_t a=uint32_t(x)*1664525u+uint32_t(y)*1013904223u+0xd34af24bu;
    a=(a^(a>>16))*0x7feb352du;
    a=(a^(a>>15))*0x846ca68bu;
    return int32_t(a^(a>>16))*(1.f/2147483648.f);
}
float noise(float x,float y){
    int i=int(std::floor(x)),j=int(std::floor(y));
    float u=ease(x-i),v=ease(y-j);
    return mix(mix(hash(i,j),hash(i+1,j),u),mix(hash(i,j+1),hash(i+1,j+1),u),v);
}
float mountain(float x,float y,int oct){
    float q=0,att=1,gain=1;
    for(int i=0;i<oct;i++){
        float n=noise(x,y);
        float m=.62f-abs(n);
        q+=att*gain*m;
        gain=mix(gain,.4f+.77f*sat(2*m),.64f);
        float x2=x*1.674f-y*1.35f+8.72f;
        y=y*1.674f+x*1.35f-7.3f;x=x2;
        att*=.403f;
    }
    return q-.39f;
}
struct Mass {
    float x,y,h,base,width,aspect,turn;
};
// The summits share a spine. Separate the spurs enough for snow to settle
// in the cirques. Lower ribs run toward the observer away from the spine.
constexpr Mass peaks[]={
    {-1.71f,2.39f,1.06f,-.37f,.53f,.52f,-.33f},
    {-1.33f,2.34f,.79f,-.28f,.48f,.83f,-.46f},
    {-1.03f,2.28f,1.13f,-.24f,.42f,.85f,-.38f},
    {-1.0f,2.24f,.93f,-.17f,.39f,.72f,.42f},
    {-.73f,2.31f,1.25f,-.19f,.264f,.71f,-.23f},
    {-.63f,2.35f,1.384f,-.26f,.358f,.66f,-.23f},
    {-.533f,2.351f,1.29f,-.28f,.202f,.78f,-.39f},
    // An eroded headwall leads down into the glacial trough. The blocks
    // share bedding angles, with successively more weathered east faces.
    {-.26f,2.73f,.97f,-.41f,.197f,.57f,-.32f},
    {-.147f,2.69f,1.013f,-.32f,.252f,.60f,-.22f},
    {-.035f,2.74f,.872f,-.32f,.233f,.58f,.18f},
    {.098f,2.66f,.67f,-.37f,.183f,.71f,.19f},
    {.214f,2.18f,.408f,-.47f,.15f,.65f,.08f},
    {.299f,2.22f,.555f,-.38f,.278f,.78f,-.19f},
    {.403f,2.29f,.451f,-.47f,.257f,.76f,-.22f},
    {.523f,2.32f,.26f,-.47f,.167f,.66f,-.33f},
    {.76f,2.61f,.16f,-.48f,.161f,.77f,.24f},
    {.47f,1.37f,.044f,-.50f,.21f,.80f,-.17f},
    {.33f,1.18f,-.04f,-.38f,.21f,.75f,-.17f},
    {2.91f,1.93f,-.02f,-.53f,.86f,.68f,-.16f},
    {3.1f,2.69f,.31f,-.49f,.89f,.46f,-.3f},
    {3.98f,2.85f,.41f,-.53f,1.02f,.65f,-.6f},
};
float strata(float x,float y) {
    // Stacked strata terminate at discrete fault lines. A coarse octave
    // erodes whole ribs while smaller strata break the ridges and peaks.
    float amplitude=1, sum=0.f;
    for(int i=0;i<6;i++){
        float cut=noise(x,y);
        float groove=abs(cut+.06f);
        sum+=amplitude*(.31f-groove+.09f*smooth(.024f,.295f,cut)-.044f);
        amplitude*=.427f;
        float z=x*1.97f-y*.73f+2.2f;
        y=x*.72f+2.06f*y-4.f;
        x=z;
    }
    return sum;
}
float river(float y){
    return 1.38f+.22f*y-.36f*std::cos(1.54f*y)-.1f*std::cos(3.26f*y+.66f);
}
float survey(float x,float y,float r){
    float upland=smooth(1.9f,7.9f,r);
    float dx=noise(x*.49f+3.87f,y*.43f),dy=noise(.51f*y-3.3f,x*.44f-4.34f);
    float a=x+.58f*dx+.14f*noise(x*2.1f,y*2.5f+5);
    float b=y+.68f*dy+.18f*noise(y*2.2f-3,x*1.86f);
    float h=mountain(.47f*a+11.497f,.37f*b-.263f,r<12?9:7);
    float bed=-.83f+upland*.86f+.14f*dx;
    float hills=(.42f+upland*.97f)*(h+.53f*noise(.66f*a,.7f*b));
    float high=bed+hills+.12f*noise(x*.26f,y*.236f);
    float snow=bed+.10f+.12f*noise(.62f*x+5.14f,y*.67f)+.12f*noise(.26f*x,.34f*y);
    float range=mix(snow,high,smooth(-.42f,.23f,high-snow));
    range-=.56f*smooth(4.5f,2.1f,r);
    // High gaps in the far skyline hold snow. Broken ribs emerge from
    // underneath the nearest massif, crossing the tributary glacier.
    float face=-2.f,fan=-1.15f;
    if(y>.21f && r<5.5f){
        float du=noise(4.1f*x,2.5f*y)*.042f+noise(10.3f*x,5.5f*y+3.8f)*.017f;
        float dv=noise(4.1f*y+7,3.3f*x)*.044f+noise(6.7f*x,6.3f*y+2)*.018f;
        float sx=x+du,sy=y+dv;
        sx+=.014f*strata(x*12.f,y*8.9f);
        sy+=.013f*strata(x*9.27f,y*9.73f);
        for(auto m:peaks){
            float u=sx-m.x,v=sy-m.y;
            float p=u-v*m.turn,q=v*m.aspect+u*.14f;
            float d=max(max(p-.26f*q,-p+.4f*q),max(q*.98f-.24f*p,-1.17f*q+.14f*p))/m.width;
            float joints=.026f*sq(d)*std::clamp(std::floor(6*p+11*q)+.61f*std::floor(13*p-6*q),-8.f,7.f);
            float asym=(p+.29f*q)/m.width;
            float slab=m.h-(m.h-m.base)*(.614f*d+.51f*d*d+joints+.215f*asym);
            float rise=abs(u*.96f-v*m.turn)+abs(q)*.73f;
            fan=max(fan,mix(.57f*m.h,-.10f,.49f)-1.28f*rise);
            face=max(face,slab*.75f);
        }
        if(max(fan,face)>range-.74f){
            float drag=strata(7.3f*x-2.7f*y,1.85f*y+.77f*x);
            float ribs=strata(27*x+5*y,15*y);
            float facets=strata(6.3f*y+3*x-1.45f,9*x);
            float notch=.5f*strata(8.3f*x+3.3f*y,3.6f*y);
            face+=.114f*drag+.021f*ribs+.068f*facets+.116f*notch;
            fan+=.128f*drag+.016f*ribs+.064f*facets;
        }
        float boundary=smooth(.21f,1.2f,y)*smooth(5.5f,4.1f,r);
        range=mix(range,max(range,max(face,fan)),boundary);
    }
    // Lateral moraines follow the long bend in the ice. The eastern edge
    // is scalloped where granitic spurs reach the tongue of the glacier.
    float lat=x-river(y);
    float edge=lat+.197f*noise(y*3.34f,x*2.f)+.076f*noise(7.f*y,12.f*x);
    float ice=-.36f+.076f*(y-3)+.014f*noise(2.8f*x,y*1.93f);
    float channel=smooth(2.42f,.86f,abs(edge))*smooth(.05f,1.7f,y)*smooth(8.4f,4.8f,y);
    float berm=.043f*sq(lat)+.0007f*noise(lat*25.f,y*1.83f);
    float floor=mix(-1.f,ice+.46f*berm,channel);
    floor+=.002f*noise(12.f*x,6.f*y)+.0016f*strata(29*x,y*19);
    float spur=-.13f-.5f*abs(x-2.71f-.54f*noise(1.2f*y+.5f,.84f*x))-.34f*abs(y-3.71f);
    range=max(range,spur+.099f*strata(7.4f*x,y*6.3f));
    float spur2=.15f-.81f*abs(x-2.37f-.54f*noise(1.2f*x,.94f*y))-.81f*abs(y-5.78f);
    range=max(range,spur2+.18f*strata(6.3f*x,y*6.3f));
    float annulus=smooth(3.8f,6.5f,r)*smooth(13,8,r);
    range+=annulus*(.392f*mountain(.83f*x+14,.72f*y-.17f,7)+.11f);
    range=max(floor,range);
    if(lat>.13f && lat<1.6f && y>1.1f && y<6.2f) {
        float knoll=.075f+.052f*strata(y*7,x*5);
        float shoulder=ice+knoll-.78f*abs(edge-.76f+.11f*std::sin(y*4.2f));
        range=mix(range,max(range,shoulder),smooth(1.1f,1.7f,y)*smooth(6.2f,5.f,y));
    }
    float crests=strata(19.3f*x,11.7f*y);
    range+=.009f*crests*smooth(.02f,.12f,range-floor);
    return mix(-.18f-.76f*r,range,smooth(.14f,1.23f,r));
}

template<typename F>void parallel(int n,F f){
    std::atomic<int> i=0;
    std::vector<std::thread> threads;
    for(unsigned t=0;t<min(14u,max(1u,std::thread::hardware_concurrency()));t++){
        threads.emplace_back([&](){for(;;){int j=i++;if(j>=n)break;f(j);}});
    }
    for(auto &t:threads)t.join();
}

struct Pixel{uint8_t r,g,b;};
uint8_t byte(float v){return uint8_t(sat(v/255.f)*255+.5f);}
Pixel color(Vec a){return {byte(a.x),byte(a.y),byte(a.z)};}
struct Range{
    int w,h;
    float step;
    std::vector<float> z,rs;
    explicit Range(int width):w(width),h(int(5.9f*w/tau)),step(tau/w),z(w*h),rs(h){
        for(int i=0;i<h;i++)rs[i]=.12f*std::exp(i*step);
        parallel(w,[&](int u){
            float a=step*(u+.5f)-tau*.5f,c=std::cos(a),s=std::sin(a);
            for(int v=0;v<h;v++)z[u*h+v]=survey(s*rs[v],c*rs[v],rs[v]);
        });
    }
    int wrap(int u)const{return (u+w)%w;}
    float sample(float x,float y)const{
        float r2=x*x+y*y;
        if(r2<.015f||r2>sq(rs.back()))return -1;
        float a=std::atan2(x,y)/step+w*.5f-.5f;
        float k=std::log(r2/.0144f)*.5f/step;
        int i=int(std::floor(a)),j=min(h-2,max(0,int(k)));
        float u=a-i,v=k-j;
        int p=wrap(i)*h+j,q=wrap(i+1)*h+j;
        return mix(mix(z[p],z[p+1],v),mix(z[q],z[q+1],v),u);
    }
    void column(int u,Pixel* day, Pixel* night,uint8_t* mask)const{
        float a=(u+.5f)*step-tau*.5f,c=std::cos(a),s=std::sin(a);
        int offset=w/4;
        int last=w/2;
        Vec sun=Vec{.91f,-.3f,.74f}.unit();
        float edge=w*.5f;
        auto put=[&](int row,Vec lit,Vec dark,uint8_t m){
            int i=row*w+u;
            day[i]=color(lit);night[i]=color(dark);mask[i]=m;
        };
        for(int v=0;v<h-1;v++){
            float d=rs[v],height=z[u*h+v];
            float top=offset-std::atan(height/d)/step;
            edge=min(edge,top);
            int first=int(std::ceil(top-.5f));
            if(first>=last)continue;
            float inv=.5f/(step*d);
            float dx=(z[wrap(u+1)*h+v]-z[wrap(u-1)*h+v])*inv;
            float dy=(z[u*h+v+1]-z[u*h+max(0,v-1)])*inv;
            Vec n=Vec{-c*dx-s*dy,s*dx-c*dy,1}.unit();
            float x=s*d,y=c*d;
            float shade=1,ao=0;
            for(float t=step*d*1.3f;t<min(d*2.8f,11.f);t*=1.28f){
                float rise=(sample(x+sun.x*t,y+sun.y*t)-height)/t;
                shade=min(shade,1-smooth(sun.z-.08f,sun.z+.033f,rise));
                ao+=sat(rise*.52f-.05f);
            }
            float crevice=sat(ao*.11f);
            float mist=1-std::exp(-d*(.060f+.038f*smooth(2.3f,9.7f,d))*std::exp(-.92f*height));
            float fog=.56f*smooth(.05f,-.55f,height)*smooth(.8f,4.f,d);
            Vec air=mix({129,170,228},{215,230,252},fog+.14f);
            float az=smooth(.12f,.85f,d);
            // Evaluate the steep faces at the actual ray/slope intersection.
            // Holding their texture constant over a radial step smears a
            // fissure vertically by dozens of pixels on a sheer cliff.
            float near=rs[max(0,v-1)];
            float lower=z[u*h+max(0,v-1)];
            for(int j=first;j<last;++j){
                float slope=std::tan(step*(offset-j-.5f));
                float f=v==0?1.f:sat((slope*near-lower)/max(.0000001f,height-lower-slope*(d-near)));
                float dist=mix(near,d,f);
                float X=dist*s,Y=dist*c,H=mix(lower,height,f);
                float g=X-.27f*Y-.17f*H, h=Y+.35f*X;
                float fault=H+.28f*g+.12f*h+.04f*noise(4*g,7*h);
                float flute=strata(22.f*g,8.1f*H-9.f*h);
                float joint=strata(51*fault,8*g+15*h);
                float breakage=noise(294*g-32*H,286*H-127*h);
                float split=mountain(X*11+H*4,Y*6-H,5);
                float mineral=sat(.49f+split*.32f-.17f*flute-.1f*joint+.086f*breakage);
                float dark=smooth(-.19f,.02f,joint+flute*1.6f+.42f+.16f*breakage);
                float wind=.108f*noise(3.5f*X,3.5f*Y-6)+.06f*noise(34*g,21*h+14*H);
                float deposit=1.f-smooth(.08f,.49f,H);
                float pockets=.049f*sat((.38f-H)*3)+.063f*deposit+.009f+crevice*.15f;
                float direction=n.z+wind+.044f*breakage;
                float seam=sat(.25f+1.54f*flute+.56f*joint+.18f*breakage);
                float ledge=mountain(X*6+H*8,Y*11-H*8,4);
                float rib=strata(24.f*(H+g*.77f+h*.14f),15.f*h);
                float shelf=mix(.0f,.332f,seam*seam)*(.69f+.61f*deposit)+.115f*ledge+.143f*rib;
                float snow=smooth(.293f,.462f,direction+pockets+shelf+.048f*smooth(3.7f,7.f,d));
                float windLip=.092f*ledge+.13f*rib+.115f*joint;
                snow=max(snow,smooth(.88f,1.086f,H+.211f*n.z+windLip));
                float lintel=abs(strata(6.4f*X-7.f*H,10.f*h+7*H)-.35f);
                float crack=1.-smooth(.018f,.056f,lintel);
                float hoarfrost=smooth(.222f,.8f,n.z+seam)*crack;
                snow=max(snow,.65f*hoarfrost);
                float sky=(.54f+.45f*n.z)*(1-.49f*crevice);
                float sunlit=sat(n.dot(sun)+mix(flute*.24f+joint*.16f+.09f*breakage,0.f,snow));
                float warm=shade*sunlit;
                Vec rock=mix({31,45,67},{110,120,136},mineral);
                Vec granite=(rock*sky+Vec{251,215,182}*((.23f+.89f*mineral)*warm))*(.63f+.37f*dark)*(.92f+.08f*crack);
                Vec ice=Vec{118,151,217}*(.94f*sky)+Vec{182,157,93}*((.12f+.90f*sunlit)*shade);
                // Fine blue shear fractures in the trunk of the glacier.
                float flat=smooth(.90f,.995f,n.z);
                float basin=flat*smooth(.1f,-.14f,H)*smooth(1.34f,.33f,abs(X-river(Y)));
                if(basin>.01f){
                    float grit=mountain(g*50,h*34,4);
                    float blue=strata((X-river(Y))*4,Y*14+g*.75f);
                    float course=X-river(Y)+.082f*std::sin(Y*5.5f)+.018f*grit;
                    float fissure=smooth(.022f,.003f,abs(std::sin(9.5f*course+.23f*blue))*.13f);
                    ice=ice-Vec{58,42,30}*(basin*sat(.31f+grit*.29f+blue*.51f+.32f*fissure));
                }
                Vec surface=mix(granite,ice,snow);
                Vec value=mix(surface,air,min(.92f,mist+.115f*fog));
                Vec blue=mix(Vec{51,75,108}*(sky*(.59f+snow*.65f)),{41,58,82},mist);
                put(j,mix({168,193,223},value,az),mix({27,42,62},blue,az),0);
            }
            last=first;
        }
        for(int j=last-1;j>=0;--j){
            float y=(offset-j)*step;
            float m=smooth(0,.95f,y);
            put(j,mix({188,216,245},{72,124,187},m),{7,13,24},255);
        }
        float limit=edge+max(.75f,.00021f*w);
        for(int j=last-2;j<=last+6;j++)mask[j*w+u]=byte(255*sat(limit-j));
    }
};

int main(int argc,char**argv){
    if(argc!=3)return 1;
    int w=std::atoi(argv[1]);
    if(w<1024||w>20000||w%4)return 2;
    std::vector<Pixel> day(w*w/2),night(w*w/2);
    std::vector<uint8_t> mask(day.size());
    Range land(w);
    parallel(w,[&](int u){land.column(u,day.data(),night.data(),mask.data());});
    auto save=[&](const char*file,const void *data,int b){
        std::ofstream out(std::string(argv[2])+"/"+file,std::ios::binary);
        out.write((const char*)data,day.size()*b);
        if(!out)std::exit(3);
    };
    save("sunlit.rgb",day.data(),3);save("moonlit.rgb",night.data(),3);save("sky.u8",mask.data(),1);
}
