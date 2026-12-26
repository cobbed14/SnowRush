from PIL import Image, ImageDraw, ImageFilter, ImageEnhance
import os, math
root=r"F:\snow\SnowRush"
src=Image.open(os.path.join(root,"client","public","hexgl","ships","thumbs","ship03.png")).convert("RGBA")
# Focus on the ship with a little zoom; the source already has a dark sci-fi frame.
crop=src.crop((34,126,734,760)).resize((512,512),Image.LANCZOS)
canvas=Image.new("RGBA",(512,512),(0,0,0,0))
mask=Image.new("L",(512,512),0)
d=ImageDraw.Draw(mask)
d.rounded_rectangle((8,8,504,504),radius=104,fill=255)
canvas.paste(crop,(0,0),mask)
# Subtle glass border + inner glow ring
overlay=Image.new("RGBA",(512,512),(0,0,0,0))
od=ImageDraw.Draw(overlay)
for i,alpha in [(0,120),(2,55),(6,28)]:
    od.rounded_rectangle((8+i,8+i,504-i,504-i),radius=104-i,outline=(92,232,255,alpha),width=3)
# top sheen
sheen=Image.new("RGBA",(512,512),(0,0,0,0))
sd=ImageDraw.Draw(sheen)
sd.ellipse((70,-180,450,230),fill=(120,235,255,26))
sheen.putalpha(Image.composite(sheen.getchannel("A"),Image.new("L",(512,512),0),mask))
canvas=Image.alpha_composite(canvas,sheen)
canvas=Image.alpha_composite(canvas,overlay)
outdir=os.path.join(root,"desktop","build"); os.makedirs(outdir,exist_ok=True)
canvas.resize((256,256),Image.LANCZOS).save(os.path.join(outdir,"icon.png"))
sizes=[16,24,32,48,64,128,256]
canvas.resize((256,256),Image.LANCZOS).save(os.path.join(outdir,"icon.ico"),format="ICO",sizes=[(s,s) for s in sizes])
print("icon",os.path.getsize(os.path.join(outdir,"icon.ico")),"bytes",sizes)
